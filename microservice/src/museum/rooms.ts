import type { MuseumRoom } from './types';

/** Initial room themes from the project plan; exhibit content is added in Phase 1. */
export const rooms: MuseumRoom[] = [
  {
    id: 'energie',
    title: 'Énergie',
    summary: 'Des solutions plus propres et accessibles.',
    exhibits: [],
  },
  {
    id: 'sante',
    title: 'Santé',
    summary: 'Des avancées qui améliorent les soins.',
    exhibits: [],
  },
  {
    id: 'espace',
    title: 'Espace',
    summary: 'Explorer, observer et mieux comprendre.',
    exhibits: [],
  },
  {
    id: 'ia-ethique',
    title: 'IA & éthique',
    summary: 'Faire progresser la technique avec discernement.',
    exhibits: [],
  },
  {
    id: 'oceans',
    title: 'Océans',
    summary: 'Mieux connaître les océans pour les préserver.',
    exhibits: [],
  },
];
