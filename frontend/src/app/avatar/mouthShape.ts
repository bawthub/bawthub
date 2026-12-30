/** What a voiced sound does to the mouth, each 0-1. */
export interface MouthShape {
  /** Jaw dropped: "ah". */
  jaw: number;
  /** Lips spread: "ee". */
  wide: number;
  /** Lips rounded: "oo". */
  round: number;
}

const ramp = (x: number, from: number, to: number) => {
  const t = Math.max(0, Math.min(1, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/**
 * The mouth for a spectrum in dB, as AnalyserNode.getFloatFrequencyData gives
 * it; null when there's no sound to go by. Vowels differ in which bands carry
 * the power: "ah" is strong at 600-1200 Hz where "ee" and "oo" are nearly
 * empty, and "ee" is far stronger above 1800 Hz than just below it. Only
 * ratios count, so a voice's loudness doesn't matter. Averaging the dB values
 * instead comes out much the same for every vowel (TASK-4737).
 */
export function mouthShape(db: ArrayLike<number>, hzPerBin: number): MouthShape | null {
  const power = (from: number, to: number) => {
    let sum = 0;
    for (let i = Math.max(1, Math.ceil(from / hzPerBin)); i < Math.min(db.length, to / hzPerBin); i++) sum += 10 ** (db[i] / 10);
    return sum;
  };
  const all = power(100, 4400);
  if (!(all > 1e-9)) return null;
  const over = (a: number, b: number) => 10 * Math.log10((a + 1e-14) / (b + 1e-14));
  const jaw = ramp(over(power(600, 1200), all), -22, -5);
  const wide = ramp(over(power(1800, 3500), power(1200, 1800)), 4, 16) * (1 - jaw * 0.6);
  return { jaw, wide, round: (1 - wide) * (1 - jaw) };
}
