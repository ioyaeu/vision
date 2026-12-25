// Préparation des images : rotation, recadrage, détection du cadre de la feuille.
export { ImageError, loadSharp } from "./sharp.ts";
export type { ImageErrorCode } from "./sharp.ts";
export { prepare } from "./prepare.ts";
export { MAX_IMAGE_PIXELS, describeLimit, oversized, readDimensions } from "./dimensions.ts";
export type { Box, Preparation, PreparedImage, Rotation } from "./prepare.ts";
export { DEFAULT_MARGIN, MIN_CONFIDENCE, detectPage } from "./detect.ts";
export type { DetectOptions, DetectedPage } from "./detect.ts";
export { NO_PREPARATION, isIdentity, parsePreparation, preparationKey } from "./preparation.ts";
