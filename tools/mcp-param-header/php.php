<?php

declare(strict_types=1);

// No application bootstrap, dotenv or transport: the reference's own
// MirroredParameters builds the headers for one call.
$autoload = getenv('PRISM_MCP_AUTOLOAD');
if (! is_string($autoload) || ! is_file($autoload)) {
    throw new RuntimeException('Set PRISM_MCP_AUTOLOAD to the MCP reference autoloader under test.');
}
require $autoload;

use Prism\Mcp\Exceptions\McpException;
use Prism\Mcp\Support\MirroredParameters;

// One tool whose single property `v` is mirrored into Mcp-Param-V, typed as the
// row says. The argument is decoded from its JSON text here, the way the client
// receives a model's arguments.
const TOOL = 'mirror_probe';

$input = json_decode(stream_get_contents(STDIN), true, flags: JSON_THROW_ON_ERROR);
$rows = [];
foreach ($input['cases'] as $entry) {
    $given = $entry['given'];
    if ($given['kind'] !== 'mirror') {
        throw new RuntimeException('Unknown parameter header operation.');
    }
    $schema = ['type' => 'object', 'properties' => ['v' => ['type' => $given['type'], 'x-mcp-header' => 'V']]];
    try {
        $arguments = json_decode('{"v":'.$given['value_json'].'}', true, flags: JSON_THROW_ON_ERROR);
        $headers = MirroredParameters::fromSchema(TOOL, $schema)->headersFor(TOOL, $arguments);
        $outcome = ['header' => $headers['Mcp-Param-V'] ?? null];
    } catch (McpException $refused) {
        $outcome = ['refused' => $refused->code()];
    } catch (Throwable $failure) {
        $outcome = ['error' => $failure::class.': '.$failure->getMessage()];
    }
    $rows[] = ['id' => $entry['id'], 'outcome' => $outcome];
}
echo json_encode($rows, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES), PHP_EOL;
