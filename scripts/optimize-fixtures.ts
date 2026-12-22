#!/usr/bin/env ts-node

/**
 * Deletes test fixtures that do not contribute to coverage.
 *
 * From largest to smallest, deletes each fixture, reruns test:coverage, and restores the file if coverage drops. Writes
 * a report of the removed files.
 */

import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { requireDefined } from '../src/utils/requireDefined';

interface CoverageData {
  statements: number;
  branches: number;
  functions: number;
  lines: number;
}

interface FileInfo {
  path: string;
  name: string;
  size: number;
}

const FIXTURES_DIR = path.join(process.cwd(), 'test/fixtures/createOcf');
const BACKUP_DIR = path.join(process.cwd(), 'test/fixtures/.backup-createOcf');

function parseCoverage(coverageOutput: string): CoverageData {
  const lines = coverageOutput.split('\n');
  let totalLine = '';

  for (const line of lines) {
    if (line.includes('All files')) {
      totalLine = line;
      break;
    }
  }

  if (!totalLine) {
    console.error('Could not find coverage summary in output');
    console.error('Output:', coverageOutput);
    throw new Error('Failed to parse coverage data');
  }

  // Format: "All files    |   XX.XX |   XX.XX |   XX.XX |   XX.XX |"
  const percentages = totalLine.match(/\d+\.\d+/g);

  if (!percentages || percentages.length < 4) {
    console.error('Could not parse coverage percentages from line:', totalLine);
    throw new Error('Failed to parse coverage percentages');
  }

  return {
    statements: parseFloat(requireDefined(percentages[0], 'statement coverage percentage')),
    branches: parseFloat(requireDefined(percentages[1], 'branch coverage percentage')),
    functions: parseFloat(requireDefined(percentages[2], 'function coverage percentage')),
    lines: parseFloat(requireDefined(percentages[3], 'line coverage percentage')),
  };
}

function runCoverage(): CoverageData {
  console.log('  Running test:coverage...');
  try {
    const output = execSync('npm run test:coverage 2>&1', {
      cwd: process.cwd(),
      encoding: 'utf-8',
      maxBuffer: 10 * 1024 * 1024,
    });

    return parseCoverage(output);
  } catch (error: any) {
    // Jest prints coverage even when it exits non-zero.
    if (error.stdout) {
      return parseCoverage(error.stdout);
    }
    throw error;
  }
}

function coverageDecreased(baseline: CoverageData, current: CoverageData): boolean {
  return (
    current.statements < baseline.statements ||
    current.branches < baseline.branches ||
    current.functions < baseline.functions ||
    current.lines < baseline.lines
  );
}

function getFixtureFilesSortedBySize(): FileInfo[] {
  const files = fs.readdirSync(FIXTURES_DIR).filter((f) => f.endsWith('.json'));

  const filesWithSize = files.map((name) => {
    const filePath = path.join(FIXTURES_DIR, name);
    const stats = fs.statSync(filePath);
    return {
      path: filePath,
      name,
      size: stats.size,
    };
  });

  filesWithSize.sort((a, b) => b.size - a.size);

  return filesWithSize;
}

function main() {
  console.log('='.repeat(80));
  console.log('Test Fixture Optimization Script');
  console.log('='.repeat(80));
  console.log();

  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }

  console.log('Step 1: Getting baseline coverage...');
  const baselineCoverage = runCoverage();
  console.log('  Baseline coverage:');
  console.log(`    Statements: ${baselineCoverage.statements}%`);
  console.log(`    Branches:   ${baselineCoverage.branches}%`);
  console.log(`    Functions:  ${baselineCoverage.functions}%`);
  console.log(`    Lines:      ${baselineCoverage.lines}%`);
  console.log();

  const files = getFixtureFilesSortedBySize();
  console.log(`Step 2: Found ${files.length} fixture files to test`);
  console.log();

  const removedFiles: string[] = [];
  const restoredFiles: string[] = [];
  let totalSizeRemoved = 0;

  const testTimes: number[] = [];
  const ESTIMATION_SAMPLE_SIZE = 5;

  for (const [i, file] of files.entries()) {
    const progress = `[${i + 1}/${files.length}]`;
    const sizeKB = (file.size / 1024).toFixed(2);

    let timeEstimate = '';
    if (testTimes.length >= ESTIMATION_SAMPLE_SIZE) {
      const avgTimePerFile = testTimes.reduce((a, b) => a + b, 0) / testTimes.length;
      const remainingFiles = files.length - i;
      const estimatedSeconds = avgTimePerFile * remainingFiles;
      const hours = Math.floor(estimatedSeconds / 3600);
      const minutes = Math.floor((estimatedSeconds % 3600) / 60);
      const seconds = Math.floor(estimatedSeconds % 60);

      if (hours > 0) {
        timeEstimate = ` (Est. ${hours}h ${minutes}m remaining)`;
      } else if (minutes > 0) {
        timeEstimate = ` (Est. ${minutes}m ${seconds}s remaining)`;
      } else {
        timeEstimate = ` (Est. ${seconds}s remaining)`;
      }
    } else if (testTimes.length > 0) {
      timeEstimate = ' (Calculating estimate...)';
    }

    console.log(`${progress} Testing ${file.name} (${sizeKB} KB)${timeEstimate}`);

    const startTime = Date.now();

    if (!fs.existsSync(file.path)) {
      console.log(`  ⚠️  File already deleted, skipping`);
      console.log();
      continue;
    }

    const backupPath = path.join(BACKUP_DIR, file.name);
    fs.copyFileSync(file.path, backupPath);

    fs.unlinkSync(file.path);
    console.log('  🗑️  Deleted file');

    try {
      const newCoverage = runCoverage();

      if (coverageDecreased(baselineCoverage, newCoverage)) {
        console.log('  ❌ Coverage decreased - restoring file');
        console.log(`     Statements: ${baselineCoverage.statements}% → ${newCoverage.statements}%`);
        console.log(`     Branches:   ${baselineCoverage.branches}% → ${newCoverage.branches}%`);
        console.log(`     Functions:  ${baselineCoverage.functions}% → ${newCoverage.functions}%`);
        console.log(`     Lines:      ${baselineCoverage.lines}% → ${newCoverage.lines}%`);

        fs.copyFileSync(backupPath, file.path);
        restoredFiles.push(file.name);
      } else {
        console.log('  ✅ Coverage maintained - keeping file deleted');
        console.log(`     Statements: ${baselineCoverage.statements}% → ${newCoverage.statements}%`);
        console.log(`     Branches:   ${baselineCoverage.branches}% → ${newCoverage.branches}%`);
        console.log(`     Functions:  ${baselineCoverage.functions}% → ${newCoverage.functions}%`);
        console.log(`     Lines:      ${baselineCoverage.lines}% → ${newCoverage.lines}%`);

        removedFiles.push(file.name);
        totalSizeRemoved += file.size;
      }
    } catch (error) {
      console.error('  ⚠️  Error running coverage - restoring file');
      console.error(error);

      fs.copyFileSync(backupPath, file.path);
      restoredFiles.push(file.name);
    }

    const testTime = (Date.now() - startTime) / 1000;
    testTimes.push(testTime);

    if (testTimes.length === ESTIMATION_SAMPLE_SIZE) {
      const avgTimePerFile = testTimes.reduce((a, b) => a + b, 0) / testTimes.length;
      const totalEstimatedSeconds = avgTimePerFile * files.length;
      const hours = Math.floor(totalEstimatedSeconds / 3600);
      const minutes = Math.floor((totalEstimatedSeconds % 3600) / 60);

      console.log('─'.repeat(80));
      console.log(`⏱️  Time Estimate Based on First ${ESTIMATION_SAMPLE_SIZE} Files:`);
      console.log(`   Average time per file: ${avgTimePerFile.toFixed(1)}s`);
      console.log(
        `   Total estimated time: ${hours}h ${minutes}m (${totalEstimatedSeconds.toFixed(0)}s) for all ${files.length} files`
      );
      console.log('─'.repeat(80));
      console.log();
    }

    console.log();
  }

  console.log('='.repeat(80));
  console.log('Summary');
  console.log('='.repeat(80));
  console.log(`Total files tested: ${files.length}`);
  console.log(`Files removed: ${removedFiles.length}`);
  console.log(`Files restored: ${restoredFiles.length}`);
  console.log(`Total size removed: ${(totalSizeRemoved / 1024 / 1024).toFixed(2)} MB`);
  console.log();

  if (removedFiles.length > 0) {
    console.log('Removed files:');
    removedFiles.forEach((name) => console.log(`  - ${name}`));
    console.log();

    const reportPath = path.join(process.cwd(), 'test/fixtures/removed-fixtures-report.txt');
    fs.writeFileSync(reportPath, `Fixtures removed on ${new Date().toISOString()}\n\n${removedFiles.join('\n')}\n`);
    console.log(`Report saved to: ${reportPath}`);
  }

  console.log();
  console.log('Backup files are available in:', BACKUP_DIR);
  console.log('='.repeat(80));
}

try {
  main();
} catch (error) {
  console.error('Fatal error:', error);
  process.exit(1);
}
