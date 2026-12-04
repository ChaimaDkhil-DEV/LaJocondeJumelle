import type { Config } from 'jest';

// Même liste que jest.config.ts (ESM_PACKAGES) : Jest charge chaque configuration seule (un import entre elles échoue).
const ESM_PACKAGES = ['fontkit', 'linebreak', 'unicode-trie', 'unicode-properties', 'restructure', 'brotli', 'dfa', 'png-js', '@noble/ciphers', '@noble/hashes', 'nanoid'];
const ESM_IGNORE = [`^(?!.*[\\\\/]node_modules[\\\\/](${ESM_PACKAGES.join('|')})[\\\\/]).*[\\\\/]node_modules[\\\\/]`];

const config: Config = {
  rootDir: '..',
  testEnvironment: 'node',
  testMatch: ['<rootDir>/test/integration/**/*.spec.ts'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }],
    // Paquets ESM sous pdfkit (export PDF) : voir test/utils/esm-transform.cjs et ESM_PACKAGES (jest.config.ts).
    '^.+\\.js$': '<rootDir>/test/utils/esm-transform.cjs',
  },
  transformIgnorePatterns: ESM_IGNORE,
  moduleFileExtensions: ['ts', 'js', 'json'],
  globalSetup: '<rootDir>/test/utils/global-setup.ts',
  globalTeardown: '<rootDir>/test/utils/global-teardown.ts',
  testTimeout: 30_000,
  clearMocks: true,
};

export default config;
