/** The text of ConcordiaService: service.js and every part in src/core/service/, as one string (for tests that pin a line of the source). */
import { readFileSync, readdirSync } from 'node:fs';

const core = new URL('../../src/core/', import.meta.url);
export const serviceFiles = ['service.js', ...readdirSync(new URL('service/', core)).filter((f) => f.endsWith('.js')).sort().map((f) => `service/${f}`)];
export const serviceSource = () => serviceFiles.map((f) => readFileSync(new URL(f, core), 'utf8')).join('\n');
