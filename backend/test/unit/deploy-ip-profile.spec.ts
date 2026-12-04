import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Serveur servi par son adresse IP (serveur d'école sans nom de domaine) : profil Caddy « ip » (certificat Let's
 * Encrypt d'adresse IP, accès local optionnel par l'adresse privée), relais HTTPS interne vers Ollama, Whisper sur
 * carte graphique (docker-compose.gpu.yml) et Caddy épinglé. Le déploiement VPS (profil « public ») reste inchangé.
 */

const ROOT = resolve(__dirname, '../../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
/** Lignes utiles d'un fichier Caddy (sans commentaires ni lignes vides). */
const directives = (path: string) =>
  read(path)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));

describe('Caddyfile : site partagé, sites du profil et relais Ollama', () => {
  const caddyfile = read('deploy/Caddyfile');

  it('le site principal importe le TLS du profil puis le bloc commun « application »', () => {
    expect(caddyfile).toMatch(/^\(application\) \{$/m);
    const site = caddyfile.split(/^\{\$DOMAIN\} \{$/m)[1]?.split(/^\}$/m)[0] ?? '';
    expect(site).toMatch(/import profiles\/\{\$CADDY_PROFILE:public\}\/tls\.caddy/);
    expect(site).toMatch(/import application/);
  });

  it('le bloc commun garde les en-têtes de sécurité et ferme les routes d’intégration', () => {
    const block = caddyfile.split(/^\(application\) \{$/m)[1]?.split(/^\}$/m)[0] ?? '';
    expect(block).toMatch(/Strict-Transport-Security "max-age=31536000; includeSubDomains"/);
    expect(block).toMatch(/Content-Security-Policy "default-src 'self'/);
    expect(block).toMatch(/handle \/api\/integrations\/\* \{\s*respond 404/);
  });

  it('importe les sites supplémentaires du profil (aucun pour public et school)', () => {
    expect(caddyfile).toMatch(/^import profiles\/\{\$CADDY_PROFILE:public\}\/sites\.caddy$/m);
    expect(directives('deploy/profiles/public/sites.caddy')).toEqual([]);
    expect(directives('deploy/profiles/school/sites.caddy')).toEqual([]);
  });

  it('chaque profil fournit ses trois fichiers', () => {
    for (const profile of readdirSync(resolve(ROOT, 'deploy/profiles'))) {
      for (const file of ['global.caddy', 'tls.caddy', 'sites.caddy'])
        expect(() => read(`deploy/profiles/${profile}/${file}`)).not.toThrow();
    }
  });

  it('relais Ollama sur le port interne 8445, certificat de l’autorité interne, cible réglable', () => {
    const relay = caddyfile.split(/^https:\/\/caddy:8445 \{$/m)[1]?.split(/^\}$/m)[0] ?? '';
    expect(relay).toMatch(/tls internal/);
    expect(relay).toMatch(/reverse_proxy \{\$OLLAMA_UPSTREAM:ljj-ollama:11434\}/);
  });
});

describe('profil Caddy « ip »', () => {
  it('certificat par défaut pour les clients sans SNI (connexion par adresse IP)', () => {
    expect(directives('deploy/profiles/ip/global.caddy')).toEqual(['default_sni {$DOMAIN}']);
  });

  it('certificat Let’s Encrypt d’adresse IP : profil ACME « shortlived »', () => {
    expect(directives('deploy/profiles/ip/tls.caddy').join(' ')).toMatch(
      /^tls \{ issuer acme \{ profile shortlived \} \}$/,
    );
  });

  it('accès local par l’adresse privée : certificat interne, même bloc que le site principal', () => {
    expect(directives('deploy/profiles/ip/sites.caddy')).toEqual([
      'https://{$LAN_ADDRESS} {',
      'tls internal',
      'import application',
      '}',
    ]);
  });
});

describe('docker-compose.yml : variables de Caddy', () => {
  const compose = read('deploy/docker-compose.yml');
  const caddy = compose.split(/^ {2}caddy:$/m)[1]?.split(/^ {2}[a-z][\w-]*:$/m)[0] ?? '';

  it('profil, adresse locale et cible Ollama transmis à Caddy (défauts : public, aucune, ljj-ollama)', () => {
    expect(caddy).toMatch(/CADDY_PROFILE: \$\{CADDY_PROFILE:-public\}/);
    expect(caddy).toMatch(/LAN_ADDRESS: \$\{LAN_ADDRESS:-\}/);
    expect(caddy).toMatch(/OLLAMA_UPSTREAM: \$\{OLLAMA_UPSTREAM:-ljj-ollama:11434\}/);
  });

  it('le profil école reste imposé par son fichier complémentaire', () => {
    expect(read('deploy/docker-compose.school.yml')).toMatch(/CADDY_PROFILE: school/);
  });
});

describe('docker-compose.gpu.yml : Whisper sur carte graphique NVIDIA', () => {
  const gpu = read('deploy/docker-compose.gpu.yml');

  it('image CUDA épinglée par empreinte (jamais une étiquette seule)', () => {
    expect(gpu).toMatch(
      /image: ghcr\.io\/speaches-ai\/speaches:0\.8\.3-cuda@sha256:[0-9a-f]{64}$/m,
    );
  });

  it('carte graphique et calcul CUDA', () => {
    expect(gpu).toMatch(/gpus: all/);
    expect(gpu).toMatch(/WHISPER__INFERENCE_DEVICE: cuda/);
    expect(gpu).toMatch(/WHISPER__COMPUTE_TYPE: float16/);
  });

  it('modèles dans un volume externe nommé, réglable', () => {
    expect(gpu).toMatch(
      /whisper_models:\s+external: true\s+name: \$\{WHISPER_MODELS_VOLUME:-hf-hub-cache\}/,
    );
  });

  it('le fichier de base garde l’image CPU épinglée (VPS sans carte graphique)', () => {
    expect(read('deploy/docker-compose.yml')).toMatch(
      /image: ghcr\.io\/speaches-ai\/speaches:0\.8\.3-cpu@sha256:[0-9a-f]{64}$/m,
    );
  });
});

describe('web.Dockerfile : Caddy épinglé', () => {
  it('construction et image finale sur la même version précise', () => {
    const dockerfile = read('deploy/web.Dockerfile');
    expect(dockerfile).toMatch(/^FROM caddy:2\.11\.9-builder AS caddy-build$/m);
    expect(dockerfile).toMatch(/^FROM caddy:2\.11\.9$/m);
    expect(dockerfile).not.toMatch(/^FROM caddy:2(-builder)?( |$)/m);
  });
});

describe('.env.example : serveur servi par adresse IP', () => {
  const env = read('deploy/.env.example');

  it('documente le profil ip, l’adresse locale, la cible Ollama et le fichier GPU, désactivés par défaut', () => {
    expect(env).toMatch(/^# CADDY_PROFILE=ip$/m);
    expect(env).toMatch(/^# LAN_ADDRESS=/m);
    expect(env).toMatch(/^# OLLAMA_UPSTREAM=ljj-ollama:11434$/m);
    expect(env).toMatch(/^# COMPOSE_OVERRIDE_FILE=deploy\/docker-compose\.gpu\.yml$/m);
    expect(env).toMatch(/^# WHISPER_MODELS_VOLUME=/m);
  });
});
