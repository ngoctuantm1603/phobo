import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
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
      'v25.0\\n18/02/2026\\n29/07/2028\\nv24.0\\n08/10/2025\\n18/02/2028',
      'v25.0',
      new Date('2028-05-01T00:00:00Z'),
    );
    assert.equal(localized.configuredExpiresAt, '2028-07-29');
    assert.equal(localized.warning, true);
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
    const fetchImpl = async () => new Response(html, { status: 200 });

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
    const statePath = join(rootDir, 'docs', 'meta-watch', 'state.json');
    const stateAfterFirst = await readFile(statePath, 'utf8');
    assert.match(
      await readFile(join(rootDir, 'docs', 'meta-watch', 'graph-api-versions.md'), 'utf8'),
      /Stable content/,
    );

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
});
