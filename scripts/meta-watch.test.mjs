import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  META_WATCH_SOURCES,
  compareGraphVersions,
  extractMainText,
  hashText,
  inspectGraphVersions,
  runMetaWatch,
} from './meta-watch.mjs';

const tempDirs = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe('meta-watch', () => {
  it('rút nội dung chính ổn định khi chỉ đổi attribute và khoảng trắng', () => {
    const first = `
      <html><body><nav>menu động</nav><main class="a">
        <h1>Graph API Changelog</h1>
        <p>Version <strong>v26.0</strong> is current.</p>
        <script>window.dynamic = "one"</script>
      </main></body></html>
    `;
    const second = `
      <html data-build="2"><body><main id="content" class="b"><h1>
        Graph API Changelog
      </h1><p data-id="99">Version <strong class="x">v26.0</strong>   is current.</p>
      </main><footer>footer khác</footer></body></html>
    `;
    const firstText = extractMainText(first);
    const secondText = extractMainText(second);
    assert.equal(firstText, secondText);
    assert.equal(hashText(firstText), hashText(secondText));
    assert.doesNotMatch(firstText, /menu động|dynamic|footer khác/);
  });

  it('so phiên bản và cảnh báo đúng theo ngày hết hạn', () => {
    assert.ok(compareGraphVersions('v27.0', 'v26.0') > 0);
    assert.ok(compareGraphVersions('v26.1', 'v26.0') > 0);
    const fixture = `
      v27.0 Released October 6, 2026 Available until October 6, 2028
      v26.0 Released May 28, 2026 Available until May 28, 2028
    `;
    const safe = inspectGraphVersions(fixture, 'v26.0', new Date('2027-11-01T00:00:00Z'));
    assert.equal(safe.latestVersion, 'v27.0');
    assert.equal(safe.configuredExpiresAt, '2028-05-28');
    assert.equal(safe.warning, false);

    const warning = inspectGraphVersions(fixture, 'v26.0', new Date('2028-04-01T00:00:00Z'));
    assert.equal(warning.warning, true);
    assert.ok(warning.daysRemaining < 90);

    const localized = inspectGraphVersions(
      `v25.0
18/02/2026
29/07/2028
v24.0
08/10/2025
18/02/2028`,
      'v25.0',
      new Date('2028-05-01T00:00:00Z'),
    );
    assert.equal(localized.configuredExpiresAt, '2028-07-29');
    assert.equal(localized.warning, true);

    const tbd = inspectGraphVersions(
      `v26.0
July 29, 2026
TBD
v25.0
February 18, 2026
July 29,2028`,
      'v26.0',
      new Date('2026-11-07T00:00:00Z'),
    );
    assert.equal(tbd.configuredExpiresAt, null);
    assert.equal(tbd.warning, false);

    const englishKnown = inspectGraphVersions(
      `v25.0
February 18, 2026
July 29,2028
v24.0
October 8, 2025
February 18, 2028`,
      'v25.0',
      new Date('2028-05-01T00:00:00Z'),
    );
    assert.equal(englishKnown.configuredExpiresAt, '2028-07-29');
  });

  it('lần đầu ghi snapshot, lần hai cùng HTML không tạo diff giả', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'phobo-meta-watch-'));
    tempDirs.push(rootDir);
    const source = {
      slug: 'graph-api-versions',
      title: 'Graph versions',
      url: 'https://example.test/versions',
    };
    const html =
      '<html><main><h1>Versions</h1><p>v27.0 Released October 6, 2026 Available until October 6, 2028</p>' +
      '<p>v26.0 Released May 28, 2026 Available until May 28, 2028</p>' +
      '<p>' +
      'Stable content '.repeat(20) +
      '</p></main></html>';
    let requestInit;
    const fetchImpl = async (_url, init) => {
      requestInit = init;
      return new Response(html, { status: 200 });
    };

    const first = await runMetaWatch({
      rootDir,
      fetchImpl,
      sources: [source],
      configuredVersion: 'v26.0',
      now: new Date('2026-11-07T01:00:00Z'),
    });
    assert.equal(first.initialized, true);
    assert.equal(first.changed, true);
    assert.equal(first.changedSources.length, 1);
    assert.equal(requestInit?.headers?.['accept-language'], 'en-US,en;q=0.9');
    const statePath = join(rootDir, 'docs', 'meta-watch', 'state.json');
    const stateAfterFirst = await readFile(statePath, 'utf8');
    const snapshot = await readFile(join(rootDir, 'docs', 'meta-watch', 'graph-api-versions.md'), 'utf8');
    assert.match(snapshot, /```text/);
    assert.match(snapshot, /Stable content/);

    const second = await runMetaWatch({
      rootDir,
      fetchImpl,
      sources: [source],
      configuredVersion: 'v26.0',
      now: new Date('2026-11-14T01:00:00Z'),
    });
    assert.equal(second.initialized, false);
    assert.equal(second.changed, false);
    assert.deepEqual(second.changedSources, []);
    assert.equal(await readFile(statePath, 'utf8'), stateAfterFirst);
  });

  it('cố định locale và chỉ giữ một snapshot khi hai nguồn trả cùng nội dung', async () => {
    assert.ok(META_WATCH_SOURCES.every((source) => source.url.includes('locale=en_US')));

    const rootDir = await mkdtemp(join(tmpdir(), 'phobo-meta-watch-duplicate-'));
    tempDirs.push(rootDir);
    const sources = [
      { slug: 'first', title: 'First', url: 'https://example.test/first?locale=en_US' },
      { slug: 'second', title: 'Second', url: 'https://example.test/second?locale=en_US' },
    ];
    const html =
      '<html><main><h1>Same Meta page</h1><p>' +
      'Stable duplicate content '.repeat(20) +
      '</p></main></html>';

    const result = await runMetaWatch({
      rootDir,
      fetchImpl: async () => new Response(html, { status: 200 }),
      sources,
      configuredVersion: 'v26.0',
      now: new Date('2026-11-07T01:00:00Z'),
    });

    assert.equal(result.changedSources.length, 1);
    assert.deepEqual(result.warnings, [
      {
        kind: 'duplicate_source',
        slug: 'second',
        url: sources[1].url,
        duplicateOf: 'first',
        message: 'Nội dung trùng first; bỏ snapshot trùng khỏi state.',
      },
    ]);
    const state = JSON.parse(await readFile(join(rootDir, 'docs', 'meta-watch', 'state.json'), 'utf8'));
    assert.deepEqual(Object.keys(state.sources), ['first']);
    await assert.rejects(readFile(join(rootDir, 'docs', 'meta-watch', 'second.md'), 'utf8'), {
      code: 'ENOENT',
    });
  });
});
