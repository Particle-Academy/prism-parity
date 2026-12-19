<?php

declare(strict_types=1);

// No application bootstrap, dotenv or real transport. A real RemoteTool and
// ResultGuard frame a fixture reply; only the protocol reply is substituted.
$autoload = getenv('PRISM_MCP_AUTOLOAD');
if (! is_string($autoload) || ! is_file($autoload)) {
    throw new RuntimeException('Set PRISM_MCP_AUTOLOAD to the MCP reference autoloader under test.');
}
require $autoload;

use Illuminate\Cache\ArrayStore;
use Illuminate\Cache\Repository;
use Illuminate\Config\Repository as Config;
use Illuminate\Foundation\Application;
use Illuminate\Http\Client\Factory;
use Illuminate\Support\Facades\Facade;
use Prism\Mcp\Client\Client;
use Prism\Mcp\Client\Protocol;
use Prism\Mcp\Client\ServerConfig;
use Prism\Mcp\Client\ToolResult;
use Prism\Mcp\Exceptions\ToolCallFailed;
use Prism\Mcp\Gates\AllowAll;
use Prism\Mcp\Support\ToolDefinition;
use Prism\Mcp\Tools\RemoteTool;
use Prism\Mcp\Transport\HttpTransport;
use Prism\Mcp\Trust\ResultGuard;

class FrameHeaderClient extends Client
{
    public function __construct(ServerConfig $config, public array $reply)
    {
        $http = new Factory;
        $http->preventStrayRequests();
        parent::__construct($config, new Protocol(new HttpTransport($http, 'https://owned.invalid', 'configured'), []), new Repository(new ArrayStore));
    }

    public function callTool(string $tool, array $arguments, array $headers = []): ToolResult
    {
        return ToolResult::from($this->server()->name, $this->reply);
    }
}

/**
 * A code point list as PHP holds it. A surrogate code point can only reach PHP
 * from application configuration (the JSON decoder refuses it on the wire), and
 * there it is its three-byte encoding.
 *
 * @param  list<int>  $points
 */
function fromCodePoints(array $points): string
{
    $out = '';
    foreach ($points as $point) {
        $out .= $point >= 0xD800 && $point <= 0xDFFF
            ? chr(0xE0 | ($point >> 12)).chr(0x80 | (($point >> 6) & 0x3F)).chr(0x80 | ($point & 0x3F))
            : mb_chr($point, 'UTF-8');
    }

    return $out;
}

$input = json_decode(stream_get_contents(STDIN), true, flags: JSON_THROW_ON_ERROR);
$app = new Application(dirname(__DIR__, 2));
$app->instance('config', new Config([]));
Facade::setFacadeApplication($app);
$rows = [];
foreach ($input['cases'] as $entry) {
    $given = $entry['given'];
    if ($given['kind'] !== 'header') {
        throw new RuntimeException('Unknown frame header operation.');
    }
    // A value that is ill-formed in TypeScript and Python is given to PHP as
    // its own ill-formed bytes; the contract checks they are ill-formed.
    $server = isset($given['php_server_hex']) ? hex2bin($given['php_server_hex']) : fromCodePoints($given['server']);
    $tool = isset($given['php_tool_hex']) ? hex2bin($given['php_tool_hex']) : fromCodePoints($given['tool']);
    $config = ServerConfig::fromArray($server, ['url' => 'https://owned.invalid', 'trust' => ['tools' => '*']]);
    $client = new FrameHeaderClient($config, ['content' => [['type' => 'text', 'text' => 'payload']], 'isError' => $given['isError']]);
    $definition = ToolDefinition::from($server, ['name' => $tool, 'description' => 'Owned fixture', 'inputSchema' => ['type' => 'object', 'properties' => []]]);
    $remote = new RemoteTool($client, $definition, new AllowAll, new ResultGuard($config->maxResultBytes), 'owned');
    try {
        $text = $remote->__invoke();
        $failed = false;
    } catch (ToolCallFailed $failure) {
        $text = $failure->getMessage();
        $failed = true;
    }
    // The same cut the entry point makes: the frame starts at its opening tag.
    // On the error path the exception names the tool before it, in bytes that
    // are not the subject of this suite.
    $start = strpos($text, '<untrusted-tool-output ');
    $rows[] = ['id' => $entry['id'], 'text' => $start === false ? $text : substr($text, $start), 'isError' => $failed];
}
echo json_encode($rows, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES), PHP_EOL;
