import { describe, expect, it } from 'vitest';
import { MetaApiError, capabilitiesFromTasks, metaErrorLogFields } from './core.js';

describe('SMOKE-FIX-01 metadata', () => {
  it('maps /me/accounts Page tasks without a Page-token request', () => {
    expect(capabilitiesFromTasks(['CREATE_CONTENT', 'ANALYZE'])).toMatchObject({
      canPublish: true,
      canReadInsights: true,
      canManageEngagement: false,
    });
    expect(capabilitiesFromTasks(['MODERATE'])).toMatchObject({
      canPublish: false,
      canReadInsights: false,
      canManageEngagement: true,
    });
  });

  it('logs Meta diagnostic fields but redacts synthetic access tokens', () => {
    const token = 'EAA' + 'A'.repeat(32);
    const error = new MetaApiError('FATAL', 'Graph error', 100, 33, undefined, {
      operation: 'listManagedPages',
      httpStatus: 400,
      type: 'OAuthException',
      fbtrace_id: 'TRACE123',
      metaMessage: 'token=' + token,
    });
    const fields = metaErrorLogFields(error, 'fallback');
    expect(fields).toMatchObject({
      operation: 'listManagedPages',
      httpStatus: 400,
      code: 100,
      error_subcode: 33,
      type: 'OAuthException',
      fbtrace_id: 'TRACE123',
    });
    expect(JSON.stringify(fields)).not.toContain(token);
    expect(fields.message).toContain('***');
  });
});
