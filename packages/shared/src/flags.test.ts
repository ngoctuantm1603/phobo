import { describe, expect, it } from 'vitest';
import { FEATURE_FLAGS, FeatureFlagKeys, getFeatureFlagDefault, isFeatureFlagKey } from './flags.js';

describe('feature flag registry', () => {
  it('cố định ba flag V1 và default đúng contract', () => {
    expect(FeatureFlagKeys.sort()).toEqual(['insights_sync', 'native_scheduling', 'publishing_enabled']);
    expect(FEATURE_FLAGS.native_scheduling.defaultEnabled).toBe(false);
    expect(getFeatureFlagDefault('insights_sync')).toBe(true);
    expect(getFeatureFlagDefault('publishing_enabled')).toBe(true);
  });

  it('không coi key ngoài registry là flag V1', () => {
    expect(isFeatureFlagKey('unknown')).toBe(false);
    expect(getFeatureFlagDefault('unknown')).toBeUndefined();
  });
});
