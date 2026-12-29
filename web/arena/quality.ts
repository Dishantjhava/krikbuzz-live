export const scales = { High: 1, Medium: 0.8, Low: 0.6 };
export type Quality = 'Auto' | keyof typeof scales;

export class Adaptive {
  level = 0;
  private slow = 0;
  private fast = 0;
  sample(ms: number) {
    this.slow = ms > 38 ? this.slow + 1 : 0;
    this.fast = ms < 24 ? this.fast + 1 : 0;
    if (this.slow >= 6 || this.fast >= 120) {
      this.level = Math.max(0, Math.min(2, this.level + (this.slow ? 1 : -1)));
      this.slow = this.fast = 0;
    }
    return [1, 0.8, 0.6][this.level]!;
  }
}
