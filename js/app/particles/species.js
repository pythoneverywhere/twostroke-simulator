import { PARTICLE_SPECIES, SPECIES_MASS, createGasParticle, getLegacyKindFromSpecies, getLegacyStateFromSpecies, normalizeParticleSpecies } from "../core.js";

globalThis.TwostrokeModules = globalThis.TwostrokeModules || {};

globalThis.TwostrokeModules.particleSpecies = {
  PARTICLE_SPECIES,
  SPECIES_MASS,
  getLegacyKindFromSpecies,
  getLegacyStateFromSpecies,
  normalizeParticleSpecies,
  createGasParticle
};
