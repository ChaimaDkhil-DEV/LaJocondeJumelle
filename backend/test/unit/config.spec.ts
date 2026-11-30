import { createECDH } from 'node:crypto';
import { ConfigError, loadConfig } from '../../src/config/config';

const valid = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/app',
  SESSION_SECRET: 'Kq7vR2mX9tLb4WzN8cPd3HsJ6yFgA1eU',
  FILES_DIR: './data/files',
  APP_ORIGIN: 'https://demandes.ecole.fr/',
};

describe('loadConfig', () => {
  it('charge une configuration valide avec les valeurs par défaut', () => {
    const config = loadConfig(valid);
    expect(config.appOrigin).toBe('https://demandes.ecole.fr');
    expect(config.port).toBe(3002);
    expect(config.ffmpegPath).toBe('ffmpeg');
  });

  it.each(['DATABASE_URL', 'SESSION_SECRET', 'FILES_DIR', 'APP_ORIGIN'])(
    'refuse de démarrer sans %s',
    (key) => {
      expect(() => loadConfig({ ...valid, [key]: '' })).toThrow(ConfigError);
    },
  );

  it.each(['Production', 'PRODUCTION', 'prod', 'production ', 'staging'])(
    'refuse NODE_ENV=« %s » au lieu de démarrer sans les protections de production',
    (value) => {
      expect(() => loadConfig({ ...valid, NODE_ENV: value })).toThrow(/NODE_ENV invalide/);
    },
  );

  it.each([
    [undefined, false],
    ['', false],
    ['development', false],
    ['test', false],
    ['production', true],
  ])('accepte NODE_ENV=%s (production : %s)', (value, isProduction) => {
    expect(loadConfig({ ...valid, NODE_ENV: value }).isProduction).toBe(isProduction);
  });

  describe.each(['SESSION_SECRET', 'QR_SIGNING_SECRET'])('%s faible', (key) => {
    it.each([
      'a'.repeat(32),
      `${'x'.repeat(31)}y`,
      'abcdefghij'.repeat(4),
      '0123456789abcdef0123456789abcdef',
      'e2e-session-secret-0123456789abcdef0123456789',
      'test-session-secret-0123456789abcdef0123456789',
      'demo-session-secret-0123456789abcdef0123456789',
    ])('refusé en production, sans être cité : %s', (secret) => {
      let message = '';
      try {
        loadConfig({ ...valid, NODE_ENV: 'production', [key]: secret });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain(`${key} trop faible`);
      expect(message).not.toContain(secret);
    });

    it('accepté hors production (tests, démonstration)', () => {
      expect(() => loadConfig({ ...valid, NODE_ENV: 'test', [key]: 'a'.repeat(32) })).not.toThrow();
    });

    it.each(['9f3b1c7e5a0d8246b7e1f9c30d5a8e6249c7b1f0e3d6a85279e4c1b0f8d3a657', 'mP4xT9qZ+r2LwV7/kB1nYc8HsJ0dGf5UaE6iOoXvRtQyWzNbMlKjHgFdSaPqWeRt'])(
      'valeur aléatoire acceptée en production',
      (secret) => {
        expect(() => loadConfig({ ...valid, NODE_ENV: 'production', [key]: secret })).not.toThrow();
      },
    );

    it('trop court : refusé', () => {
      expect(() => loadConfig({ ...valid, [key]: 'court' })).toThrow(new RegExp(`${key} doit contenir au moins 32 caractères`));
    });
  });

  it('secret des QR codes : le sien, sinon celui des sessions (QR déjà imprimés)', () => {
    expect(loadConfig(valid).qrSecret).toBe(valid.SESSION_SECRET);
    expect(loadConfig({ ...valid, QR_SIGNING_SECRET: '' }).qrSecret).toBe(valid.SESSION_SECRET);
    const qr = 'Zt5nC8vK1pWx4RbQ7yLm2HsD9fJg3EaU';
    expect(loadConfig({ ...valid, QR_SIGNING_SECRET: qr })).toMatchObject({ qrSecret: qr, sessionSecret: valid.SESSION_SECRET });
    // Reprendre l'ancien SESSION_SECRET garde les QR imprimés valides quand celui des sessions change.
    expect(() => loadConfig({ ...valid, NODE_ENV: 'production', QR_SIGNING_SECRET: valid.SESSION_SECRET })).not.toThrow();
  });

  it.each([
    'http://demandes.ecole.fr',
    'https://localhost',
    'https://127.0.0.1',
    'https://[::1]',
    'https://https://demandes.ecole.fr',
    'https://serveur',
    'https://demandes.ecole.example',
    'https://app.localhost',
    'https://demandes.ecole.fr/chemin',
    'https://demandes.ecole.fr/?a=1',
    'https://u:p@demandes.ecole.fr',
  ])('production : refuse APP_ORIGIN=%s', (origin) => {
    expect(() => loadConfig({ ...valid, NODE_ENV: 'production', APP_ORIGIN: origin })).toThrow(/APP_ORIGIN/);
  });

  it.each([
    ['https://demandes.ecole.fr/', 'https://demandes.ecole.fr'],
    ['https://demandes.ecole.tn:8443', 'https://demandes.ecole.tn:8443'],
  ])('production : accepte APP_ORIGIN=%s', (origin, expected) => {
    expect(loadConfig({ ...valid, NODE_ENV: 'production', APP_ORIGIN: origin }).appOrigin).toBe(expected);
  });

  it.each(['mailto:a@b.fr', 'ftp://demandes.ecole.fr', 'javascript:alert(1)'])('refuse partout APP_ORIGIN=%s', (origin) => {
    expect(() => loadConfig({ ...valid, APP_ORIGIN: origin })).toThrow(/APP_ORIGIN/);
  });

  it('développement : http://localhost reste accepté', () => {
    expect(loadConfig({ ...valid, APP_ORIGIN: 'http://localhost:5173' }).appOrigin).toBe('http://localhost:5173');
  });

  it.each(['true', '3', '10', '0.0.0.0/0', '::/0', '128.0.0.0/1', 'loopback, 0.0.0.0/0', '10.0.0.0/7'])(
    'production : refuse TRUST_PROXY=%s (adresse IP falsifiable)',
    (value) => {
      expect(() => loadConfig({ ...valid, NODE_ENV: 'production', TRUST_PROXY: value })).toThrow(/^TRUST_PROXY trop large/);
    },
  );

  it.each(['uniquelocal', 'loopback', 'false', '1', '2', '10.0.0.0/8', '172.30.255.2', 'fd00::/8'])(
    'production : accepte TRUST_PROXY=%s',
    (value) => {
      expect(() => loadConfig({ ...valid, NODE_ENV: 'production', TRUST_PROXY: value })).not.toThrow();
    },
  );

  it('production : refuse JOBS_ENABLED=false (clôtures, rappels et anonymisation arrêtés)', () => {
    expect(() => loadConfig({ ...valid, NODE_ENV: 'production', JOBS_ENABLED: 'false' })).toThrow(/JOBS_ENABLED/);
    expect(loadConfig({ ...valid, NODE_ENV: 'test', JOBS_ENABLED: 'false' }).jobsEnabled).toBe(false);
  });

  it('refuse la valeur d’exemple de SESSION_SECRET', () => {
    const placeholder = 'remplacer-par-une-valeur-aleatoire-de-32-caracteres-minimum';
    expect(() => loadConfig({ ...valid, SESSION_SECRET: placeholder })).toThrow(ConfigError);
  });

  it('rend le cookie Secure par défaut, et toujours en production', () => {
    expect(loadConfig(valid).cookieSecure).toBe(true);
    expect(loadConfig({ ...valid, COOKIE_SECURE: 'false' }).cookieSecure).toBe(false);
    expect(loadConfig({ ...valid, COOKIE_SECURE: 'false', NODE_ENV: 'production' }).cookieSecure).toBe(true);
  });

  it('limite les connexions à 5 par minute, réglable hors production uniquement', () => {
    expect(loadConfig(valid).loginRateLimit).toBe(5);
    expect(loadConfig({ ...valid, LOGIN_RATE_LIMIT: '1000' }).loginRateLimit).toBe(1000);
    expect(loadConfig({ ...valid, LOGIN_RATE_LIMIT: '1000', NODE_ENV: 'production' }).loginRateLimit).toBe(5);
  });

  it('active les jobs planifiés sauf si JOBS_ENABLED=false', () => {
    expect(loadConfig(valid).jobsEnabled).toBe(true);
    expect(loadConfig({ ...valid, JOBS_ENABLED: 'false' }).jobsEnabled).toBe(false);
  });

  it('refuse un secret de session trop court', () => {
    expect(() => loadConfig({ ...valid, SESSION_SECRET: 'court' })).toThrow(/32 caractères/);
  });

  it('refuse une origine invalide', () => {
    expect(() => loadConfig({ ...valid, APP_ORIGIN: 'pas une url' })).toThrow(ConfigError);
  });
});

describe('loadConfig — APP_LOCAL_ORIGINS (démonstration en ligne)', () => {
  it('n’autorise que APP_ORIGIN par défaut', () => {
    expect(loadConfig(valid).allowedOrigins).toEqual(['https://demandes.ecole.fr']);
    expect(loadConfig({ ...valid, APP_LOCAL_ORIGINS: '  ' }).allowedOrigins).toEqual(['https://demandes.ecole.fr']);
  });

  it('ajoute les adresses locales, APP_ORIGIN restant l’origine des liens', () => {
    const config = loadConfig({ ...valid, APP_LOCAL_ORIGINS: 'http://127.0.0.1:4173/, http://localhost:4173' });
    expect(config.appOrigin).toBe('https://demandes.ecole.fr');
    expect(config.allowedOrigins).toEqual([
      'https://demandes.ecole.fr',
      'http://127.0.0.1:4173',
      'http://localhost:4173',
    ]);
  });

  it.each(['https://autre.fr', 'http://192.168.1.10:4173', 'pas une url', 'ftp://127.0.0.1:21'])(
    'refuse « %s » : seules les adresses de ce poste sont admises',
    (value) => {
      expect(() => loadConfig({ ...valid, APP_LOCAL_ORIGINS: value })).toThrow(/^APP_LOCAL_ORIGINS invalide/);
    },
  );

  it('est refusé en production', () => {
    expect(() =>
      loadConfig({ ...valid, NODE_ENV: 'production', APP_LOCAL_ORIGINS: 'http://127.0.0.1:4173' }),
    ).toThrow(/APP_LOCAL_ORIGINS.*production/);
  });
});

describe('loadConfig — SCHOOL_TIMEZONE (R4)', () => {
  it('vaut Europe/Paris par défaut', () => {
    expect(loadConfig(valid).schoolTimezone).toBe('Europe/Paris');
    expect(loadConfig({ ...valid, SCHOOL_TIMEZONE: '  ' }).schoolTimezone).toBe('Europe/Paris');
  });

  it('accepte un identifiant IANA valide', () => {
    expect(loadConfig({ ...valid, SCHOOL_TIMEZONE: ' America/Montreal ' }).schoolTimezone).toBe('America/Montreal');
  });

  it.each(['Europe/Nulle-Part', 'GMT+25', 'pas un fuseau'])('refuse « %s » au démarrage avec un message explicite', (value) => {
    expect(() => loadConfig({ ...valid, SCHOOL_TIMEZONE: value })).toThrow(ConfigError);
    expect(() => loadConfig({ ...valid, SCHOOL_TIMEZONE: value })).toThrow(/^SCHOOL_TIMEZONE invalide/);
  });
});

describe('loadConfig — TRUST_PROXY (FR-004)', () => {
  const trustProxy = (value?: string) => loadConfig(value === undefined ? valid : { ...valid, TRUST_PROXY: value }).trustProxy;

  it('vaut loopback par défaut', () => {
    expect(trustProxy()).toBe('loopback');
  });

  it('accepte true, false et un nombre de proxys', () => {
    expect(trustProxy('true')).toBe(true);
    expect(trustProxy('false')).toBe(false);
    expect(trustProxy('2')).toBe(2);
  });

  it.each([
    ['uniquelocal', 'uniquelocal'],
    ['loopback, 10.0.0.0/8', 'loopback,10.0.0.0/8'],
    ['::1', '::1'],
    [' linklocal ', 'linklocal'],
  ])('accepte la liste « %s »', (value, expected) => {
    expect(trustProxy(value)).toBe(expected);
  });

  it.each(["n'importe quoi", '-1', '10.0.0.0/99', 'loopback,'])('refuse « %s » au démarrage', (value) => {
    expect(() => trustProxy(value)).toThrow(ConfigError);
    expect(() => trustProxy(value)).toThrow(/^TRUST_PROXY invalide/);
  });
});

describe('loadConfig — assistance IA (009, FR-019, FR-020)', () => {
  it('est désactivée par défaut, délai de 15 s et 10 appels par fenêtre', () => {
    expect(loadConfig(valid).assist).toEqual({
      suggestionProvider: 'disabled',
      transcriptionProvider: 'disabled',
      timeoutMs: 15_000,
      transcriptionTimeoutMs: 120_000,
      rateLimit: 10,
      demoTranscript: null,
      claude: null,
      ollama: null,
      whisper: null,
    });
  });

  it('accepte le fournisseur de démonstration hors production', () => {
    const config = loadConfig({
      ...valid,
      ASSIST_SUGGESTION_PROVIDER: 'demo',
      ASSIST_TRANSCRIPTION_PROVIDER: 'demo',
      ASSIST_DEMO_TRANSCRIPT: '  Texte fixe  ',
    });
    expect(config.assist).toMatchObject({ suggestionProvider: 'demo', transcriptionProvider: 'demo', demoTranscript: 'Texte fixe' });
  });

  it.each(['ASSIST_SUGGESTION_PROVIDER', 'ASSIST_TRANSCRIPTION_PROVIDER'])('refuse demo en production (%s)', (key) => {
    expect(() => loadConfig({ ...valid, NODE_ENV: 'production', [key]: 'demo' })).toThrow(ConfigError);
  });

  it.each(['openai', 'DEMO ', 'on'])('refuse un fournisseur inconnu (%s)', (value) => {
    expect(() => loadConfig({ ...valid, ASSIST_SUGGESTION_PROVIDER: value })).toThrow(ConfigError);
  });

  it('borne le délai entre 1 000 et 20 000 ms', () => {
    expect(loadConfig({ ...valid, ASSIST_TIMEOUT_MS: '1000' }).assist.timeoutMs).toBe(1000);
    expect(loadConfig({ ...valid, ASSIST_TIMEOUT_MS: '20000' }).assist.timeoutMs).toBe(20_000);
    for (const value of ['999', '20001', 'abc', '1.5']) {
      expect(() => loadConfig({ ...valid, ASSIST_TIMEOUT_MS: value })).toThrow(ConfigError);
    }
  });

  // 010 : connecteurs réels, désactivés par défaut ; configuration complète exigée au démarrage.
  it('connecteur Claude : clé obligatoire, modèle par défaut, clé jamais citée dans l’erreur', () => {
    const config = loadConfig({ ...valid, ASSIST_SUGGESTION_PROVIDER: 'claude', ANTHROPIC_API_KEY: ' sk-ant-test ' });
    expect(config.assist.suggestionProvider).toBe('claude');
    expect(config.assist.claude).toEqual({ apiKey: 'sk-ant-test', model: 'claude-opus-5-5' });
    expect(loadConfig({ ...valid, ASSIST_SUGGESTION_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'k', ASSIST_CLAUDE_MODEL: 'claude-sonnet-5-5' }).assist.claude?.model).toBe(
      'claude-sonnet-5-5',
    );
    // Autorisé en production (contrairement à demo), avec sa clé.
    expect(loadConfig({ ...valid, NODE_ENV: 'production', ASSIST_SUGGESTION_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'k' }).assist.claude).not.toBeNull();
    expect(() => loadConfig({ ...valid, ASSIST_SUGGESTION_PROVIDER: 'claude' })).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => loadConfig({ ...valid, ASSIST_SUGGESTION_PROVIDER: 'claude', ANTHROPIC_API_KEY: '  ' })).toThrow(ConfigError);
    // Sans le connecteur choisi, la clé éventuelle n'est pas retenue.
    expect(loadConfig({ ...valid, ANTHROPIC_API_KEY: 'k' }).assist.claude).toBeNull();
  });

  it('connecteur Ollama : adresse et modèle par défaut, adresse http(s) valide, https en production', () => {
    const base = { ...valid, ASSIST_SUGGESTION_PROVIDER: 'ollama' };
    expect(loadConfig(base).assist.suggestionProvider).toBe('ollama');
    expect(loadConfig(base).assist.ollama).toEqual({ url: 'http://ljj-ollama:11434', model: 'qwen3:4b', caFile: null });
    expect(loadConfig({ ...base, ASSIST_OLLAMA_URL: '  ', ASSIST_OLLAMA_MODEL: '  ' }).assist.ollama).toEqual({
      url: 'http://ljj-ollama:11434',
      model: 'qwen3:4b',
      caFile: null,
    });
    expect(loadConfig({ ...base, ASSIST_OLLAMA_URL: ' http://localhost:11434/ ', ASSIST_OLLAMA_MODEL: ' qwen3:8b ' }).assist.ollama).toEqual({
      url: 'http://localhost:11434',
      model: 'qwen3:8b',
      caFile: null,
    });
    for (const url of ['pas une url', 'ftp://ollama.ecole.fr']) {
      expect(() => loadConfig({ ...base, ASSIST_OLLAMA_URL: url })).toThrow(/ASSIST_OLLAMA_URL/);
    }
    // Échanges chiffrés exigés en production (constitution, principe IV) : l'adresse par défaut ne suffit pas.
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow(/https/);
    expect(
      loadConfig({ ...base, NODE_ENV: 'production', ASSIST_OLLAMA_URL: 'https://ollama.ecole.fr', ASSIST_OLLAMA_CA_FILE: '/caddy/root.crt' }).assist.ollama?.url,
    ).toBe('https://ollama.ecole.fr');
    // Sans le connecteur choisi, la configuration éventuelle n'est pas retenue.
    expect(loadConfig({ ...valid, ASSIST_OLLAMA_URL: 'http://localhost:11434' }).assist.ollama).toBeNull();
  });

  it('connecteur Ollama : certificat de l’autorité interne (ASSIST_OLLAMA_CA_FILE), facultatif hors production, nettoyé', () => {
    const base = { ...valid, ASSIST_SUGGESTION_PROVIDER: 'ollama' };
    expect(loadConfig(base).assist.ollama?.caFile).toBeNull();
    expect(loadConfig({ ...base, ASSIST_OLLAMA_CA_FILE: '   ' }).assist.ollama?.caFile).toBeNull();
    expect(loadConfig({ ...base, ASSIST_OLLAMA_CA_FILE: ' /caddy/root.crt ' }).assist.ollama?.caFile).toBe('/caddy/root.crt');
    // Sans le connecteur choisi, le chemin éventuel n'est pas retenu.
    expect(loadConfig({ ...valid, ASSIST_OLLAMA_CA_FILE: '/caddy/root.crt' }).assist.ollama).toBeNull();
  });

  it('connecteur Ollama en production : https et certificat de l’autorité interne exigés', () => {
    const production = { ...valid, NODE_ENV: 'production', ASSIST_SUGGESTION_PROVIDER: 'ollama', ASSIST_OLLAMA_URL: 'https://ollama.ecole.fr' };
    // Certificat absent ou vide : refus au démarrage.
    expect(() => loadConfig(production)).toThrow(/ASSIST_OLLAMA_CA_FILE/);
    expect(() => loadConfig({ ...production, ASSIST_OLLAMA_CA_FILE: '  ' })).toThrow(/ASSIST_OLLAMA_CA_FILE/);
    // Le certificat ne dispense pas de https.
    expect(() => loadConfig({ ...production, ASSIST_OLLAMA_URL: 'http://ljj-ollama:11434', ASSIST_OLLAMA_CA_FILE: '/caddy/root.crt' })).toThrow(/https/);
    // Configuration complète : adresse https et chemin nettoyé.
    expect(loadConfig({ ...production, ASSIST_OLLAMA_CA_FILE: ' /caddy/root.crt ' }).assist.ollama).toEqual({
      url: 'https://ollama.ecole.fr',
      model: 'qwen3:4b',
      caFile: '/caddy/root.crt',
    });
  });

  it('connecteur Ollama : les erreurs ne citent ni l’adresse ni le chemin du certificat', () => {
    const production = { ...valid, NODE_ENV: 'production', ASSIST_SUGGESTION_PROVIDER: 'ollama' };
    const messageOf = (env: NodeJS.ProcessEnv): string => {
      try {
        loadConfig(env);
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error('configuration acceptée');
    };
    const messages = [
      messageOf({ ...production, ASSIST_OLLAMA_URL: 'http://serveur-secret.interne:11434', ASSIST_OLLAMA_CA_FILE: '/chemin/secret/root.crt' }),
      messageOf({ ...production, ASSIST_OLLAMA_URL: 'https://serveur-secret.interne' }),
      messageOf({ ...valid, ASSIST_SUGGESTION_PROVIDER: 'ollama', ASSIST_OLLAMA_URL: 'ftp://serveur-secret.interne', ASSIST_OLLAMA_CA_FILE: '/chemin/secret/root.crt' }),
    ];
    for (const message of messages) expect(message).not.toMatch(/secret/);
  });

  it('langue de transcription Whisper : français par défaut, code de langue ou « auto » (détection)', () => {
    const base = { ...valid, ASSIST_TRANSCRIPTION_PROVIDER: 'whisper', ASSIST_WHISPER_URL: 'http://whisper.ecole.local:8000' };
    expect(loadConfig(base).assist.whisper?.language).toBe('fr');
    expect(loadConfig({ ...base, ASSIST_WHISPER_LANGUAGE: '  ' }).assist.whisper?.language).toBe('fr');
    expect(loadConfig({ ...base, ASSIST_WHISPER_LANGUAGE: 'ar' }).assist.whisper?.language).toBe('ar');
    expect(loadConfig({ ...base, ASSIST_WHISPER_LANGUAGE: ' EN ' }).assist.whisper?.language).toBe('en');
    expect(loadConfig({ ...base, ASSIST_WHISPER_LANGUAGE: 'auto' }).assist.whisper?.language).toBeNull();
    expect(loadConfig({ ...base, ASSIST_WHISPER_LANGUAGE: 'AUTO' }).assist.whisper?.language).toBeNull();
    for (const value of ['français', 'a', 'fr-FR', '12', 'ar;en']) {
      expect(() => loadConfig({ ...base, ASSIST_WHISPER_LANGUAGE: value })).toThrow(ConfigError);
    }
  });

  it('connecteur Whisper : adresse valide obligatoire, https en production, modèle par défaut', () => {
    const config = loadConfig({ ...valid, ASSIST_TRANSCRIPTION_PROVIDER: 'whisper', ASSIST_WHISPER_URL: 'http://whisper.ecole.local:8000' });
    expect(config.assist.transcriptionProvider).toBe('whisper');
    expect(config.assist.whisper).toEqual({ url: 'http://whisper.ecole.local:8000', model: 'Systran/faster-whisper-small', apiKey: null, caFile: null, language: 'fr' });
    expect(
      loadConfig({
        ...valid,
        NODE_ENV: 'production',
        ASSIST_TRANSCRIPTION_PROVIDER: 'whisper',
        ASSIST_WHISPER_URL: 'https://whisper.ecole.fr',
        ASSIST_WHISPER_MODEL: 'Systran/faster-whisper-medium',
        ASSIST_WHISPER_API_KEY: 'secret',
      }).assist.whisper,
    ).toEqual({ url: 'https://whisper.ecole.fr', model: 'Systran/faster-whisper-medium', apiKey: 'secret', caFile: null, language: 'fr' });
    // 011 : autorité interne de Caddy (certificat racine, lu à chaque appel par le connecteur).
    expect(
      loadConfig({ ...valid, ASSIST_TRANSCRIPTION_PROVIDER: 'whisper', ASSIST_WHISPER_URL: 'https://caddy:8444', ASSIST_WHISPER_CA_FILE: ' /caddy/root.crt ' })
        .assist.whisper?.caFile,
    ).toBe('/caddy/root.crt');
    for (const url of [undefined, '', 'pas une url', 'ftp://whisper.ecole.fr']) {
      expect(() => loadConfig({ ...valid, ASSIST_TRANSCRIPTION_PROVIDER: 'whisper', ASSIST_WHISPER_URL: url })).toThrow(ConfigError);
    }
    // Échanges chiffrés exigés en production (constitution, principe IV).
    expect(() =>
      loadConfig({ ...valid, NODE_ENV: 'production', ASSIST_TRANSCRIPTION_PROVIDER: 'whisper', ASSIST_WHISPER_URL: 'http://whisper.ecole.fr' }),
    ).toThrow(/https/);
  });

  // 011 : propositions par règles (moteur demoSuggest), sans service externe, autorisées en production.
  it('fournisseur de propositions rules : accepté en production, sans clé ni configuration', () => {
    const config = loadConfig({ ...valid, NODE_ENV: 'production', ASSIST_SUGGESTION_PROVIDER: 'rules' });
    expect(config.assist).toMatchObject({ suggestionProvider: 'rules', claude: null });
    expect(loadConfig({ ...valid, ASSIST_SUGGESTION_PROVIDER: 'rules' }).assist.suggestionProvider).toBe('rules');
  });

  it('rules n’existe pas pour la transcription ; la transcription demo reste interdite en production', () => {
    expect(() => loadConfig({ ...valid, ASSIST_TRANSCRIPTION_PROVIDER: 'rules' })).toThrow(ConfigError);
    expect(() =>
      loadConfig({ ...valid, NODE_ENV: 'production', ASSIST_SUGGESTION_PROVIDER: 'rules', ASSIST_TRANSCRIPTION_PROVIDER: 'demo' }),
    ).toThrow(/ASSIST_TRANSCRIPTION_PROVIDER=demo/);
  });

  it('n’accepte chaque connecteur que pour son usage', () => {
    expect(() => loadConfig({ ...valid, ASSIST_SUGGESTION_PROVIDER: 'whisper' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...valid, ASSIST_TRANSCRIPTION_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'k' })).toThrow(ConfigError);
  });

  // 011 : délai propre à la transcription (un vocal de 3 min sur processeur dépasse 20 s).
  it('borne le délai de transcription entre 1 000 et 300 000 ms, indépendamment des propositions', () => {
    const config = loadConfig({ ...valid, ASSIST_TRANSCRIPTION_TIMEOUT_MS: '180000', ASSIST_TIMEOUT_MS: '5000' });
    expect(config.assist).toMatchObject({ transcriptionTimeoutMs: 180_000, timeoutMs: 5000 });
    expect(loadConfig({ ...valid, ASSIST_TRANSCRIPTION_TIMEOUT_MS: '300000' }).assist.transcriptionTimeoutMs).toBe(300_000);
    for (const value of ['999', '300001', 'abc', '2.5']) {
      expect(() => loadConfig({ ...valid, ASSIST_TRANSCRIPTION_TIMEOUT_MS: value })).toThrow(ConfigError);
    }
  });

  it('exige une limite d’appels entière et positive', () => {
    expect(loadConfig({ ...valid, ASSIST_RATE_LIMIT: '3' }).assist.rateLimit).toBe(3);
    for (const value of ['0', '-1', '2.5', 'x']) {
      expect(() => loadConfig({ ...valid, ASSIST_RATE_LIMIT: value })).toThrow(ConfigError);
    }
  });
});

/** 014, T004 : clés d'identification du serveur pour le push (D9, FR-013, research R10). */
describe('loadConfig — notifications push (014)', () => {
  // Paire P-256 réelle, produite pour le test : jamais versionnée.
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const publicKey = ecdh.getPublicKey().toString('base64url');
  // getPrivateKey() omet les zéros de tête (31 octets une fois sur ~260) : on complète à 32 octets.
  const privateKey = Buffer.from(ecdh.getPrivateKey().toString('hex').padStart(64, '0'), 'hex').toString('base64url');
  const push = {
    PUSH_VAPID_PUBLIC_KEY: publicKey,
    PUSH_VAPID_PRIVATE_KEY: privateKey,
    PUSH_VAPID_SUBJECT: 'mailto:direction@ecole.example',
  };

  it('est désactivé sans aucune des trois variables', () => {
    expect(loadConfig(valid).push).toBeNull();
  });

  it('traite des variables vides ou faites d’espaces comme absentes', () => {
    expect(loadConfig({ ...valid, PUSH_VAPID_PUBLIC_KEY: '', PUSH_VAPID_PRIVATE_KEY: '  ', PUSH_VAPID_SUBJECT: '' }).push).toBeNull();
  });

  it('accepte une clé privée dont le premier octet est nul (32 octets, cas jusque-là aléatoire)', () => {
    const privateKey = Buffer.concat([Buffer.from([0]), Buffer.alloc(31, 7)]).toString('base64url');
    expect(loadConfig({ ...valid, ...push, PUSH_VAPID_PRIVATE_KEY: privateKey }).push?.privateKey).toBe(privateKey);
  });

  it('lit les trois variables valides', () => {
    expect(loadConfig({ ...valid, ...push }).push).toEqual({
      publicKey,
      privateKey,
      subject: 'mailto:direction@ecole.example',
    });
    expect(loadConfig({ ...valid, ...push, PUSH_VAPID_SUBJECT: 'https://ecole.example/contact' }).push?.subject).toBe(
      'https://ecole.example/contact',
    );
  });

  it.each([
    [['PUSH_VAPID_PUBLIC_KEY'], 'PUSH_VAPID_PUBLIC_KEY'],
    [['PUSH_VAPID_PRIVATE_KEY'], 'PUSH_VAPID_PRIVATE_KEY'],
    [['PUSH_VAPID_SUBJECT'], 'PUSH_VAPID_SUBJECT'],
    [['PUSH_VAPID_PUBLIC_KEY', 'PUSH_VAPID_SUBJECT'], 'PUSH_VAPID_PUBLIC_KEY, PUSH_VAPID_SUBJECT'],
  ])('refuse une configuration partielle (manque %j) en nommant les variables manquantes', (absent, named) => {
    const env: Record<string, string> = { ...valid, ...push };
    for (const key of absent) delete env[key];
    expect(() => loadConfig(env)).toThrow(ConfigError);
    expect(() => loadConfig(env)).toThrow(named);
  });

  it('refuse une clé publique qui n’est pas un point P-256 non compressé (65 octets, 0x04)', () => {
    const compressed = Buffer.concat([Buffer.from([0x02]), ecdh.getPublicKey().subarray(1, 33)]).toString('base64url');
    const wrongPrefix = Buffer.concat([Buffer.from([0x05]), ecdh.getPublicKey().subarray(1)]).toString('base64url');
    for (const value of [compressed, wrongPrefix, 'pas-du-base64url!', publicKey.slice(0, 40)]) {
      expect(() => loadConfig({ ...valid, ...push, PUSH_VAPID_PUBLIC_KEY: value })).toThrow(ConfigError);
    }
  });

  it('refuse une clé privée qui ne fait pas 32 octets, sans jamais la citer', () => {
    const tooLong = Buffer.alloc(48, 7).toString('base64url');
    for (const value of [tooLong, privateKey.slice(0, 20), 'cle privee secrete']) {
      let message = '';
      try {
        loadConfig({ ...valid, ...push, PUSH_VAPID_PRIVATE_KEY: value });
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        message = (error as Error).message;
      }
      expect(message).toContain('PUSH_VAPID_PRIVATE_KEY');
      expect(message).not.toContain(value);
    }
  });

  it('exige un sujet mailto: ou https:', () => {
    for (const value of ['direction@ecole.example', 'http://ecole.example', 'mailto:', 'https://', 'ftp://ecole.example']) {
      expect(() => loadConfig({ ...valid, ...push, PUSH_VAPID_SUBJECT: value })).toThrow(ConfigError);
    }
  });

  it('ne cite jamais la clé privée, quelle que soit l’erreur', () => {
    for (const env of [
      { ...valid, PUSH_VAPID_PRIVATE_KEY: privateKey },
      { ...valid, ...push, PUSH_VAPID_SUBJECT: 'pas un sujet' },
      { ...valid, ...push, PUSH_VAPID_PUBLIC_KEY: 'x' },
    ]) {
      expect(() => loadConfig(env)).toThrow(ConfigError);
      try {
        loadConfig(env);
      } catch (error) {
        expect((error as Error).message).not.toContain(privateKey);
      }
    }
  });
});

/** 015 — automatisations externes (n8n) et canaux des communications aux parents : désactivés par défaut. */
describe('loadConfig : n8n et canaux externes (015)', () => {
  const secret = 's'.repeat(32);

  describe('production', () => {
    const shared = 'Zt5nC8vK1pWx4RbQ7yLm2HsD9fJg3EaU';
    const production = { ...valid, NODE_ENV: 'production', N8N_SHARED_SECRET: shared };

    it.each(['http://n8n:5678/webhook/ljj', 'https://n8n.ecole.fr/webhook/ljj'])('accepte le webhook %s', (url) => {
      expect(loadConfig({ ...production, N8N_WEBHOOK_URL: url }).n8n?.webhookUrl).toBe(url);
    });

    it.each(['http://n8n.ecole.fr/webhook/ljj', 'http://203.0.113.7/webhook', 'http://[2001:db8::1]/webhook'])(
      'refuse le webhook non chiffré %s hors du réseau Docker',
      (url) => {
        expect(() => loadConfig({ ...production, N8N_WEBHOOK_URL: url })).toThrow(/N8N_WEBHOOK_URL doit utiliser https/);
      },
    );

    it('refuse un secret partagé égal à un autre secret, ou faible', () => {
      const n8n = { ...production, N8N_WEBHOOK_URL: 'http://n8n:5678/webhook/ljj' };
      expect(() => loadConfig({ ...n8n, N8N_SHARED_SECRET: valid.SESSION_SECRET })).toThrow(/N8N_SHARED_SECRET doit être différent/);
      expect(() => loadConfig({ ...n8n, QR_SIGNING_SECRET: shared })).toThrow(/N8N_SHARED_SECRET doit être différent/);
      expect(() => loadConfig({ ...n8n, N8N_SHARED_SECRET: 'a'.repeat(32) })).toThrow(/N8N_SHARED_SECRET trop faible/);
    });

    it('refuse des canaux externes sans n8n : les messages ne partiraient jamais', () => {
      expect(() => loadConfig({ ...valid, NODE_ENV: 'production', PARENT_COMM_CHANNELS: 'EMAIL' })).toThrow(/PARENT_COMM_CHANNELS/);
    });
  });

  it('sans variable : aucun envoi vers n8n, aucun canal externe', () => {
    const config = loadConfig(valid);
    expect(config.n8n).toBeNull();
    expect(config.parentCommunicationChannels).toEqual([]);
  });

  it('URL et secret ensemble, délai par défaut de 10 s', () => {
    const config = loadConfig({ ...valid, N8N_WEBHOOK_URL: 'http://n8n:5678/webhook/ljj', N8N_SHARED_SECRET: secret });
    expect(config.n8n).toEqual({ webhookUrl: 'http://n8n:5678/webhook/ljj', secret, timeoutMs: 10_000 });
  });

  it.each([
    [{ N8N_WEBHOOK_URL: 'http://n8n:5678/webhook/ljj' }, /N8N_SHARED_SECRET/],
    [{ N8N_SHARED_SECRET: secret }, /N8N_WEBHOOK_URL/],
    [{ N8N_WEBHOOK_URL: 'ftp://n8n', N8N_SHARED_SECRET: secret }, /N8N_WEBHOOK_URL/],
    [{ N8N_WEBHOOK_URL: 'http://n8n:5678/x', N8N_SHARED_SECRET: 'court' }, /32 caractères/],
    [{ N8N_WEBHOOK_URL: 'http://n8n:5678/x', N8N_SHARED_SECRET: secret, N8N_TIMEOUT_MS: '50' }, /N8N_TIMEOUT_MS/],
    [{ PARENT_COMM_CHANNELS: 'EMAIL,SMS' }, /PARENT_COMM_CHANNELS/],
  ])('refuse une configuration incomplète ou invalide (%j)', (extra, message) => {
    expect(() => loadConfig({ ...valid, ...extra })).toThrow(message);
  });

  it('le secret n’apparaît jamais dans un message d’erreur', () => {
    const leaky = 'secret-tres-confidentiel'.padEnd(40, 'x');
    expect(() => loadConfig({ ...valid, N8N_WEBHOOK_URL: 'pas une url', N8N_SHARED_SECRET: leaky })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining(leaky) }),
    );
  });

  it('canaux activés : e-mail et WhatsApp Business, sans doublon ni espace', () => {
    expect(loadConfig({ ...valid, PARENT_COMM_CHANNELS: ' whatsapp, EMAIL ,email' }).parentCommunicationChannels).toEqual(['EMAIL', 'WHATSAPP']);
  });
});

/** CAPTCHA Cloudflare Turnstile : les deux clés ou aucune ; jamais les clés de test en production. */
describe('loadConfig — CAPTCHA Turnstile', () => {
  const keys = { TURNSTILE_SITE_KEY: '0x4AAAAAAAsite-fictive', TURNSTILE_SECRET_KEY: '0x4AAAAAAAsecret-fictif' };
  const testKeys = { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' };

  it('désactivé par défaut ; une variable vide compte comme absente', () => {
    expect(loadConfig(valid).turnstile).toBeNull();
    expect(loadConfig({ ...valid, TURNSTILE_SITE_KEY: '', TURNSTILE_SECRET_KEY: '  ' }).turnstile).toBeNull();
  });

  it('activé avec les deux clés, en développement comme en production', () => {
    const expected = { siteKey: keys.TURNSTILE_SITE_KEY, secretKey: keys.TURNSTILE_SECRET_KEY, testKeys: false };
    expect(loadConfig({ ...valid, ...keys }).turnstile).toEqual(expected);
    expect(loadConfig({ ...valid, ...keys, NODE_ENV: 'production' }).turnstile).toEqual(expected);
  });

  it.each(['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY'])('refuse de démarrer si seule %s manque, sans citer l’autre clé', (key) => {
    const load = () => loadConfig({ ...valid, ...keys, [key]: '' });
    expect(load).toThrow(ConfigError);
    expect(load).toThrow(key);
    expect(load).not.toThrow(keys.TURNSTILE_SECRET_KEY);
  });

  it('clés de test officielles : acceptées hors production, refusées en production', () => {
    expect(loadConfig({ ...valid, ...testKeys }).turnstile).toMatchObject({ testKeys: true });
    for (const mixed of [testKeys, { ...keys, TURNSTILE_SITE_KEY: testKeys.TURNSTILE_SITE_KEY }, { ...keys, TURNSTILE_SECRET_KEY: testKeys.TURNSTILE_SECRET_KEY }]) {
      expect(() => loadConfig({ ...valid, ...mixed, NODE_ENV: 'production' })).toThrow(/clés de test/);
    }
  });

  it('refuse un mélange clé de test et vraie clé : aucune connexion ne pourrait aboutir', () => {
    expect(() => loadConfig({ ...valid, ...keys, TURNSTILE_SITE_KEY: testKeys.TURNSTILE_SITE_KEY })).toThrow(ConfigError);
    expect(() => loadConfig({ ...valid, ...keys, TURNSTILE_SECRET_KEY: testKeys.TURNSTILE_SECRET_KEY })).toThrow(ConfigError);
  });

  it.each([
    ['clé publique illisible', { TURNSTILE_SITE_KEY: 'deux mots' }],
    ['clé secrète illisible', { TURNSTILE_SECRET_KEY: 'deux mots' }],
    ['valeur d’exemple', { TURNSTILE_SECRET_KEY: 'remplacer-par-la-cle-secrete' }],
    ['deux fois la même clé', { TURNSTILE_SITE_KEY: keys.TURNSTILE_SECRET_KEY }],
  ])('refuse une valeur invalide : %s, sans la citer', (_label, over) => {
    const load = () => loadConfig({ ...valid, ...keys, ...over });
    expect(load).toThrow(ConfigError);
    expect(load).not.toThrow(keys.TURNSTILE_SECRET_KEY);
  });
});
