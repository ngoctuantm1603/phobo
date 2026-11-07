import { describe, expect, it } from 'vitest';
import { PUBLIC_ROUTE } from '../auth/auth.constants.js';
import { APP_VERSION } from '../config.js';
import { VersionController } from './version.controller.js';

describe('VersionController', () => {
  it('exposes only the public application version at GET /version', () => {
    const handler = VersionController.prototype.getVersion;

    expect(new VersionController().getVersion()).toEqual({ version: APP_VERSION });
    expect(Reflect.getMetadata('path', VersionController)).toBe('/');
    expect(Reflect.getMetadata('path', handler)).toBe('version');
    expect(Reflect.getMetadata(PUBLIC_ROUTE, handler)).toBe(true);
  });
});
