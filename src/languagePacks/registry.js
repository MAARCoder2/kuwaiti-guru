import { BN_AR_KW_PACK } from './bn_ar_kw.js';
import { BN_EN_IELTS_STUB } from './bn_en_ielts.stub.js';

export const DEFAULT_NATIVE_LANG = 'bn';
export const DEFAULT_TARGET_LANG = 'ar-KW';
export const DEFAULT_SPACE_ID = 'bn__ar-kw';

export const NATIVE_LANGUAGES = [
  { id: 'bn', label: 'বাংলা (Bangla)', comingSoon: false },
];

export const LANGUAGE_PACKS = {
  [BN_AR_KW_PACK.spaceId]: BN_AR_KW_PACK,
  [BN_EN_IELTS_STUB.spaceId]: BN_EN_IELTS_STUB,
};

export function makeSpaceId(nativeLang = DEFAULT_NATIVE_LANG, targetLang = DEFAULT_TARGET_LANG) {
  return `${String(nativeLang).toLowerCase()}__${String(targetLang).toLowerCase()}`;
}

export function getLanguagePack(spaceId = DEFAULT_SPACE_ID) {
  const key = String(spaceId || DEFAULT_SPACE_ID).toLowerCase();
  return LANGUAGE_PACKS[key] || LANGUAGE_PACKS[DEFAULT_SPACE_ID];
}

export function listAvailableTargetLangs(nativeLang = DEFAULT_NATIVE_LANG) {
  const nat = String(nativeLang || DEFAULT_NATIVE_LANG).toLowerCase();
  return Object.values(LANGUAGE_PACKS).filter((pack) => pack.nativeLang.toLowerCase() === nat);
}

export function listNativeLangs() {
  return NATIVE_LANGUAGES;
}
