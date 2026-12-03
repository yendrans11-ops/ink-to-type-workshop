// Tiered optical reference sizing for Tamil characters & syllables so single letters lock to an invariant baseline and cap height.

export type TamilGlyphCategory = "single" | "medium" | "wide";

/**
 * Categorizes a Tamil glyph.
 * - "single": All standalone vowels (அ–ஔ), consonants (க–ன), and consonant+pulli (க்–ன்).
 * - "medium": Consonant + single vowel sign (கி, கு, கெ, கே, கை).
 * - "wide": Multi-component conjuncts (மொ, மோ, மௌ, ணொ, ணோ, ளௌ, க்ஷ).
 */
export function classifyTamilGlyph(label: string): TamilGlyphCategory {
  if (!label || !/[\u0B80-\u0BFF]/u.test(label)) {
    return "single";
  }

  // Multi-part wide compounds: precomposed two-part vowel signs (ொ ோ ௌ: \u0BCA-\u0BCC),
  // decomposed kombu (ெ ே ை) + thunai kaal (ா) / au sign (ௗ), 3+ codepoint conjuncts, or க்ஷ.
  const hasTwoPartSign = /(?:\u0BCA|\u0BCB|\u0BCC)/u.test(label);
  const hasKombu = /(?:\u0B92|\u0B93|\u0B94|\u0BC6|\u0BC7|\u0BC8)/u.test(label);
  const hasPostSign = /(?:\u0BBE|\u0BD7)/u.test(label);
  const codePoints = Array.from(label);

  if (hasTwoPartSign || (hasKombu && hasPostSign) || codePoints.length >= 3 || label.includes("க்ஷ")) {
    return "wide";
  }

  // Consonant + single vowel sign (exclude \u0BCD pulli / virama so க்–ன் stay "single")
  if (codePoints.length === 2 && !/\u0BCD/u.test(label)) {
    return "medium";
  }

  // Single base vowels, consonants, and pulli forms
  return "single";
}

/**
 * Standardized font size for 1000-unit DrawPad canvas.
 * Fixed at 820 for single Tamil letters so cap-height aligns uniformly while leaving room
 * for ascenders (ஓ, க், ி) and descenders (ஆ, ழ, ஞ).
 */
export function getDrawPadReferenceFontSize(label: string, isTamil: boolean): number {
  if (!isTamil) return 960;

  const category = classifyTamilGlyph(label);
  switch (category) {
    case "single":
      return 820;
    case "medium":
      return 800;
    case "wide":
      return 700;
  }
}

/**
 * Returns optical guide font size for grid tiles (GlyphTile / CharacterSheet).
 */
export function getTileReferenceFontSize(label: string, isTamil: boolean): number {
  if (!isTamil) return 600;

  const category = classifyTamilGlyph(label);
  switch (category) {
    case "single":
      return 600; // Matches English grid preview
    case "medium":
      return 530;
    case "wide":
      return 450;
  }
}
