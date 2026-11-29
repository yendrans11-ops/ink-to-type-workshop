// Latin and Anti-Robot double-letter ligatures (tt, ll, ee, oo, etc.)
// Reached through OpenType 'liga' feature; unencoded in font cmap.

export const LATIN_LIGATURE_BASE = 0xf1000;

export type LatinLigatureDef = {
  id: number;
  label: string; // e.g. "tt"
  name: string;  // e.g. "t_t"
  seq: number[]; // e.g. [0x74, 0x74]
  category: "double-letter" | "connecting-pair";
  description: string;
};

export const ANTI_ROBOT_LIGATURES: LatinLigatureDef[] = [
  // Core Double Letters (High-frequency repetitive typing)
  { id: LATIN_LIGATURE_BASE + 0, label: "tt", name: "t_t", seq: [0x74, 0x74], category: "double-letter", description: "Double t with continuous shared crossbar" },
  { id: LATIN_LIGATURE_BASE + 1, label: "ll", name: "l_l", seq: [0x6c, 0x6c], category: "double-letter", description: "Double l with natural height variation" },
  { id: LATIN_LIGATURE_BASE + 2, label: "ee", name: "e_e", seq: [0x65, 0x65], category: "double-letter", description: "Double e with organic loop connector" },
  { id: LATIN_LIGATURE_BASE + 3, label: "oo", name: "o_o", seq: [0x6f, 0x6f], category: "double-letter", description: "Double o with top joining tie" },
  { id: LATIN_LIGATURE_BASE + 4, label: "ff", name: "f_f", seq: [0x66, 0x66], category: "double-letter", description: "Double f joined crossbar" },
  { id: LATIN_LIGATURE_BASE + 5, label: "ss", name: "s_s", seq: [0x73, 0x73], category: "double-letter", description: "Double s with distinct organic curves" },
  { id: LATIN_LIGATURE_BASE + 6, label: "mm", name: "m_m", seq: [0x6d, 0x6d], category: "double-letter", description: "Double m natural handwriting flow" },
  { id: LATIN_LIGATURE_BASE + 7, label: "pp", name: "p_p", seq: [0x70, 0x70], category: "double-letter", description: "Double p continuous descender flow" },
  { id: LATIN_LIGATURE_BASE + 8, label: "cc", name: "c_c", seq: [0x63, 0x63], category: "double-letter", description: "Double c varied curvature" },
  { id: LATIN_LIGATURE_BASE + 9, label: "dd", name: "d_d", seq: [0x64, 0x64], category: "double-letter", description: "Double d natural loop spacing" },
  { id: LATIN_LIGATURE_BASE + 10, label: "rr", name: "r_r", seq: [0x72, 0x72], category: "double-letter", description: "Double r relaxed shoulder join" },
  { id: LATIN_LIGATURE_BASE + 11, label: "bb", name: "b_b", seq: [0x62, 0x62], category: "double-letter", description: "Double b continuous entry" },
  { id: LATIN_LIGATURE_BASE + 12, label: "nn", name: "n_n", seq: [0x6e, 0x6e], category: "double-letter", description: "Double n alternating apex rhythm" },

  // Common Handwritten Connecting Pairs
  { id: LATIN_LIGATURE_BASE + 13, label: "th", name: "t_h", seq: [0x74, 0x68], category: "connecting-pair", description: "Crossbar of t leading into h ascender" },
  { id: LATIN_LIGATURE_BASE + 14, label: "fi", name: "f_i", seq: [0x66, 0x69], category: "connecting-pair", description: "Hood of f embracing dot of i" },
  { id: LATIN_LIGATURE_BASE + 15, label: "fl", name: "f_l", seq: [0x66, 0x6c], category: "connecting-pair", description: "Hood of f flowing into ascender of l" },
  { id: LATIN_LIGATURE_BASE + 16, label: "st", name: "s_t", seq: [0x73, 0x74], category: "connecting-pair", description: "Top curve of s sweeping into crossbar of t" },
  { id: LATIN_LIGATURE_BASE + 17, label: "ch", name: "c_h", seq: [0x63, 0x68], category: "connecting-pair", description: "Fluid c stroke leading into h ascender" },
];

const byId = new Map(ANTI_ROBOT_LIGATURES.map((l) => [l.id, l]));
const byText = new Map(ANTI_ROBOT_LIGATURES.map((l) => [l.label, l]));
const bySeq = new Map(ANTI_ROBOT_LIGATURES.map((l) => [l.seq.join(","), l]));

export const latinLigatureById = (id: number) => byId.get(id);
export const latinLigatureByText = (text: string) => byText.get(text);
export const latinLigatureBySeq = (seq: number[]) => bySeq.get(seq.join(","));
export const isLatinLigatureId = (cp: number) => byId.has(cp);
