export const POLICY_MODULE = 'dsh-analysis-view/skill-policy';
export const POLICY_ID = 'trajectory-skill-policy';
export const POLICY_PROVIDER = 'trajectory-preset-skill-policy';
export function disabledSkillNames(rows = []) {
  return new Set(
    rows
      .filter(row => row.name === POLICY_MODULE && row.disabled !== true)
      .flatMap(row => (Array.isArray(row.config?.disabled) ? row.config.disabled : []))
      .map(item => (typeof item === 'string' ? item : item.name))
  );
}
