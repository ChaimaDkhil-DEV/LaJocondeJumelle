import type { Config } from 'jest';

/**
 * Paquets ESM sous pdfmake / pdfkit et docx (export des emplois du temps), transpilés en CommonJS pour Jest : voir
 * test/utils/esm-transform.cjs. Certains sont installés dans un node_modules imbriqué (pdfmake/node_modules/…).
 * Même liste dans test/jest-integration.config.ts (Jest charge chaque configuration seule).
 */
const ESM_PACKAGES = [
  'fontkit',
  'linebreak',
  'unicode-trie',
  'unicode-properties',
  'restructure',
  'brotli',
  'dfa',
  'png-js',
  '@noble/ciphers',
  '@noble/hashes',
  'nanoid',
];
/** Fichiers de node_modules laissés tels quels : tous, sauf ceux d'un paquet ESM de la liste (même imbriqué). */
const ESM_IGNORE = [`^(?!.*[\\\\/]node_modules[\\\\/](${ESM_PACKAGES.join('|')})[\\\\/]).*[\\\\/]node_modules[\\\\/]`];

const config: Config = {
  rootDir: '.',
  testEnvironment: 'node',
  testMatch: ['<rootDir>/test/unit/**/*.spec.ts'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }],
    '^.+\\.js$': '<rootDir>/test/utils/esm-transform.cjs',
  },
  transformIgnorePatterns: ESM_IGNORE,
  moduleFileExtensions: ['ts', 'js', 'json'],
  setupFiles: ['<rootDir>/test/utils/unit-setup.ts'],
  clearMocks: true,
};

export default config;
