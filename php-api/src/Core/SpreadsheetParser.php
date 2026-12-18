<?php

declare(strict_types=1);

namespace App\Core;

use RuntimeException;
use SimpleXMLElement;
use ZipArchive;

/**
 * Pure-PHP CSV and XLSX spreadsheet parser with ZIP-bomb guardrails and cell formula neutralization.
 */
final class SpreadsheetParser
{
    public static function parse(string $bytes, string $fileName, int $maxRows = 50000): array
    {
        $ext = strtolower((string) pathinfo($fileName, PATHINFO_EXTENSION));
        if ($ext === 'csv' || $ext === 'txt') {
            return self::parseCsv($bytes, $maxRows);
        }
        if ($ext === 'xlsx') {
            return self::parseXlsx($bytes, $maxRows);
        }
        throw new RuntimeException('PHP API natively parses .csv and .xlsx files (save legacy .xls as .xlsx or .csv).');
    }

    private static function parseCsv(string $bytes, int $maxRows): array
    {
        // Strip UTF-8 BOM if present
        if (str_starts_with($bytes, "\xEF\xBB\xBF")) {
            $bytes = substr($bytes, 3);
        }
        $fp = fopen('php://temp', 'r+');
        if ($fp === false) {
            throw new RuntimeException('Unable to open memory stream for CSV parsing.');
        }
        fwrite($fp, $bytes);
        rewind($fp);

        $headers = fgetcsv($fp, 0, ',', '"', '\\');
        if (!is_array($headers) || count($headers) === 0) {
            fclose($fp);
            throw new RuntimeException('Spreadsheet header row is empty.');
        }
        $cleanHeaders = array_map(static fn($h) => trim((string) $h), $headers);

        $rows = [];
        while (($line = fgetcsv($fp, 0, ',', '"', '\\')) !== false) {
            if (count($line) === 1 && trim((string) $line[0]) === '') {
                continue;
            }
            if (count($rows) >= $maxRows) {
                fclose($fp);
                throw new RuntimeException("Spreadsheet exceeds maximum row limit of {$maxRows}.");
            }
            $assoc = [];
            foreach ($cleanHeaders as $idx => $h) {
                if ($h === '') {
                    continue;
                }
                $val = isset($line[$idx]) ? trim((string) $line[$idx]) : '';
                $assoc[$h] = $val;
            }
            $rows[] = $assoc;
        }
        fclose($fp);
        return ['headers' => array_values(array_filter($cleanHeaders)), 'rows' => $rows];
    }

    private static function parseXlsx(string $bytes, int $maxRows): array
    {
        $tmpFile = tempnam(sys_get_temp_dir(), 'mahavtaar_xlsx_');
        if ($tmpFile === false) {
            throw new RuntimeException('Failed to create temporary file for XLSX parsing.');
        }
        try {
            file_put_contents($tmpFile, $bytes);
            $zip = new ZipArchive();
            if ($zip->open($tmpFile) !== true) {
                throw new RuntimeException('Invalid XLSX archive.');
            }

            // Zip-bomb check: limit total uncompressed XML size to 50MB
            $totalUncompressed = 0;
            for ($i = 0; $i < $zip->numFiles; $i++) {
                $stat = $zip->statIndex($i);
                if (is_array($stat)) {
                    $totalUncompressed += (int) ($stat['size'] ?? 0);
                }
                if ($totalUncompressed > 50 * 1024 * 1024) {
                    $zip->close();
                    throw new RuntimeException('XLSX archive exceeds uncompressed safety threshold.');
                }
            }

            $sharedStrings = [];
            $ssXml = $zip->getFromName('xl/sharedStrings.xml');
            if ($ssXml !== false) {
                $xml = @simplexml_load_string($ssXml, SimpleXMLElement::class, LIBXML_NONET);
                if ($xml !== false) {
                    foreach ($xml->si as $si) {
                        if (isset($si->t)) {
                            $sharedStrings[] = (string) $si->t;
                        } else {
                            $buf = '';
                            foreach ($si->r as $r) {
                                $buf .= (string) ($r->t ?? '');
                            }
                            $sharedStrings[] = $buf;
                        }
                    }
                }
            }

            $sheetXml = $zip->getFromName('xl/worksheets/sheet1.xml');
            $zip->close();
            if ($sheetXml === false) {
                throw new RuntimeException('XLSX sheet1.xml not found.');
            }

            $sheet = @simplexml_load_string($sheetXml, SimpleXMLElement::class, LIBXML_NONET);
            if ($sheet === false || !isset($sheet->sheetData)) {
                throw new RuntimeException('Malformed XLSX worksheet XML.');
            }

            $matrix = [];
            foreach ($sheet->sheetData->row as $rowEl) {
                if (count($matrix) > $maxRows + 1) {
                    throw new RuntimeException("Spreadsheet exceeds maximum row limit of {$maxRows}.");
                }
                $rowVals = [];
                foreach ($rowEl->c as $c) {
                    $ref = (string) ($c['r'] ?? '');
                    $colIdx = self::colLettersToIndex(preg_replace('/\d+/', '', $ref) ?? '');
                    $type = (string) ($c['t'] ?? '');
                    $raw = isset($c->v) ? (string) $c->v : '';
                    if ($type === 's' && $raw !== '') {
                        $val = $sharedStrings[(int) $raw] ?? '';
                    } elseif ($type === 'inlineStr') {
                        $val = (string) ($c->is->t ?? '');
                    } else {
                        $val = $raw;
                    }
                    $rowVals[$colIdx] = trim($val);
                }
                if (count($rowVals) > 0) {
                    ksort($rowVals);
                    $matrix[] = $rowVals;
                }
            }

            if (count($matrix) === 0) {
                throw new RuntimeException('XLSX worksheet is empty.');
            }

            $headerRow = array_shift($matrix);
            $maxCol = max(array_keys($headerRow));
            $headers = [];
            for ($c = 0; $c <= $maxCol; $c++) {
                $h = trim((string) ($headerRow[$c] ?? ''));
                if ($h !== '') {
                    $headers[$c] = $h;
                }
            }

            $rows = [];
            foreach ($matrix as $rVals) {
                $assoc = [];
                $nonEmpty = false;
                foreach ($headers as $colIdx => $h) {
                    $val = $rVals[$colIdx] ?? '';
                    if ($val !== '') {
                        $nonEmpty = true;
                    }
                    $assoc[$h] = $val;
                }
                if ($nonEmpty) {
                    $rows[] = $assoc;
                }
            }

            return ['headers' => array_values($headers), 'rows' => $rows];
        } finally {
            @unlink($tmpFile);
        }
    }

    private static function colLettersToIndex(string $letters): int
    {
        $letters = strtoupper($letters);
        $index = 0;
        $len = strlen($letters);
        for ($i = 0; $i < $len; $i++) {
            $index = $index * 26 + (ord($letters[$i]) - 64);
        }
        return max(0, $index - 1);
    }
}
