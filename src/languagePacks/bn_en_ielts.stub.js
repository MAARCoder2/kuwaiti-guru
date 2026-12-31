/**
 * Minimal schema contract stub for future IELTS English (bn -> en-IELTS) plug-in.
 * Deliberately does NOT include full IELTS curriculum or UI yet.
 * Validates that our multi-language engine supports two fundamentally different pedagogies:
 *  - Kuwaiti Arabic (RTL, dialect Harakat, word breakdown)
 *  - IELTS English (LTR, Band 1-9 rubric, Part 1/2/3 timed speaking metadata)
 */
export const BN_EN_IELTS_STUB = {
  spaceId: 'bn__en-ielts',
  nativeLang: 'bn',
  targetLang: 'en-IELTS',
  labelBn: 'IELTS ইংরেজি',
  nativeLabel: 'বাংলা',
  shortLabel: 'bn → en-IELTS',
  comingSoon: true,
  direction: 'ltr',
  script: 'Latin',
  supportsHarakat: false,
  supportsWordBreakdown: false,
  teacherName: 'IELTS Mentor',
  totalDays: 30,
  voiceConfig: {
    voiceName: 'Charon',
    ttsStyle: 'clear, neutral examiner tone, measured pace',
    fallbackTargetLang: 'en-GB',
    fallbackNativeLang: 'bn-BD',
  },
  rubric: {
    type: 'ielts_speaking_band_1_9',
    dimensions: [
      { id: 'fluencyCoherence', label: 'Fluency & Coherence', minBand: 1, maxBand: 9 },
      { id: 'lexicalResource', label: 'Lexical Resource', minBand: 1, maxBand: 9 },
      { id: 'grammaticalRange', label: 'Grammatical Range & Accuracy', minBand: 1, maxBand: 9 },
      { id: 'pronunciation', label: 'Pronunciation', minBand: 1, maxBand: 9 },
    ],
  },
  examParts: [
    { part: 1, label: 'Introduction & Interview', targetSeconds: 240 },
    { part: 2, label: 'Long Turn (Cue Card)', prepSeconds: 60, targetSeconds: 120 },
    { part: 3, label: 'Two-Way Discussion', targetSeconds: 240 },
  ],
  getDayLesson: () => null,
  getPhraseById: () => null,
  getAllPhrases: () => [],
  buildSystemPrompt: () => {
    throw new Error('bn__en-ielts pack is not activated yet (coming soon).');
  },
};

export default BN_EN_IELTS_STUB;
