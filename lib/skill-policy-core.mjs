export const POLICY_MODULE = 'dsh-trajectory-tree/skill-policy';
export const LEGACY_POLICY_MODULES = new Set(['dsh-analysis-view/skill-policy']);
export const POLICY_ID = 'trajectory-skill-policy';
export const POLICY_PROVIDER = 'trajectory-preset-skill-policy';
export function isPolicyModule(name) {
  return name === POLICY_MODULE || LEGACY_POLICY_MODULES.has(name);
}
export function disabledSkillNames(rows = []) {
  return new Set(
    rows
      .filter(row => isPolicyModule(row.name) && row.disabled !== true)
      .flatMap(row => (Array.isArray(row.config?.disabled) ? row.config.disabled : []))
      .map(item => (typeof item === 'string' ? item : item.name))
  );
}
