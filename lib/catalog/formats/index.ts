import type { Format } from "./types";
import { intentumdiffRegistry } from "./intentumdiff-registry";
import { rsRichMarketplace } from "./rs-rich-marketplace";

export type { Format, ImportResult } from "./types";
export { ext } from "./types";

const FORMATS: Format[] = [intentumdiffRegistry, rsRichMarketplace];

export const getFormat = (id: string) => FORMATS.find((f) => f.id === id);
export const listFormats = () => FORMATS;
