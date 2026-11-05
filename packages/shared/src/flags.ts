export const FEATURE_FLAGS = {
  native_scheduling: { defaultEnabled: false },
  insights_sync: { defaultEnabled: true },
  publishing_enabled: { defaultEnabled: true },
} as const;

export type FeatureFlagKey = keyof typeof FEATURE_FLAGS;
export const FeatureFlagKeys = Object.keys(FEATURE_FLAGS) as FeatureFlagKey[];

export function isFeatureFlagKey(value: string): value is FeatureFlagKey {
  return Object.prototype.hasOwnProperty.call(FEATURE_FLAGS, value);
}

export function getFeatureFlagDefault(key: string): boolean | undefined {
  return isFeatureFlagKey(key) ? FEATURE_FLAGS[key].defaultEnabled : undefined;
}
