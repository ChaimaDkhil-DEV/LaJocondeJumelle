// Transformation Jest des paquets ESM sous pdfkit (export PDF des emplois du temps) : fontkit, linebreak et leurs
// dépendances n'existent qu'en modules ESM. Node 24 les charge lui-même par require() en production ; le registre de
// modules de Jest ne le fait qu'avec --experimental-vm-modules, qui fait fuir la mémoire d'un fichier de test à
// l'autre (environ 30 Mo par fichier : la suite d'intégration finit à court de mémoire). On les transpile donc en
// CommonJS avec le compilateur TypeScript du projet. Liste des paquets : ESM_PACKAGES dans les configurations Jest.
const ts = require('typescript');

module.exports = {
  process(source, filename) {
    // import.meta n'existe pas en CommonJS : son url devient celle du fichier (lecture des données, ex. data.trie).
    const cjsSource = source.replace(/\bimport\.meta\.url\b/g, "require('node:url').pathToFileURL(__filename).href");
    const { outputText } = ts.transpileModule(cjsSource, {
      fileName: filename,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, allowJs: true, esModuleInterop: true },
    });
    return { code: outputText };
  },
};
