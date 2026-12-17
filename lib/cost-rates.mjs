// DeepSeek API pricing table (CNY / 1M tokens): [off-peak, peak].
export const DEEPSEEK_PRICES = {
  'deepseek-flash': { cacheHit: [0.02, 0.04], cacheMiss: [1, 2], output: [4, 8] },
  'deepseek-v4-pro': { cacheHit: [0.15, 0.3], cacheMiss: [4.5, 9], output: [13.5, 27] },
};

export function isPeakTime(time) {
  if (typeof time !== 'number') return false;
  const beijing = new Date(time + 8 * 3600 * 1000);
  const day = beijing.getUTCDay();
  const hour = beijing.getUTCHours();
  return day >= 1 && day <= 5 && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18));
}
