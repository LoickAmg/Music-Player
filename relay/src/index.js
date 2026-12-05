// Relais de Music Player (Cloudflare Workers + Durable Objects).
//
// 1. Partage (salles) : met en relation deux appareils qui ont le même code de partage, puis
//    passe les messages de l'un à l'autre. Il ne voit que des données chiffrées de bout en
//    bout : la clé est tirée des mots du code, que le relais ne reçoit jamais (seul le numéro
//    de salle lui est donné). Rien n'est enregistré ; une salle se ferme au bout de 15 minutes.
//
// 2. Proches (profils) : chaque appareil qui l'active a un code d'ami (« K7QM-2D9X »). On
//    s'ajoute par ce code ; l'ajout n'aboutit que si l'autre accepte. Le relais garde pour
//    chaque profil son nom, ce qu'il écoute en ce moment (effacé au bout d'une heure), les
//    demandes en attente, les messages chiffrés (60 jours), la liste des amis autorisés à lire
//    ce statut, et les jetons FCM de ses appareils liés (#22), rien d'autre. Un profil sans
//    activité pendant un an est effacé, et son propriétaire peut l'effacer à tout moment.
//    Notifications poussées (#22) : un message ou une demande de proche pousse une notification
//    par Firebase Cloud Messaging (jamais le contenu, chiffré de bout en bout) aux jetons
//    enregistrés. Sans la clé de compte de service (secret Wrangler FCM_SERVICE_ACCOUNT, posée
//    par le propriétaire), ces appels ne font rien : la vérification périodique côté appli
//    (ProchesService, Android) reste alors le seul moyen de recevoir un message appli fermée.
//
// 3. Zone (sur option) : annuaire des profils qui ont choisi d'être visibles des personnes de
//    leur ville, d'après l'adresse IP vue par Cloudflare (jamais de position GPS). Une
//    annonce s'efface au bout de 10 minutes.
//
// 4. Colis : un son joint à un message entre proches, pour qu'il arrive même si le
//    destinataire a l'appli fermée. Il est chiffré sur l'appareil (la clé voyage dans le message,
//    lui-même chiffré de bout en bout) : le relais ne garde que des morceaux illisibles, 7 jours
//    au plus, puis les efface.

const ROOM = /^[0-9]{4,8}$/;
const ROLES = new Set(["envoi", "reception"]);
// Salle d'envoi par code : fermée si personne ne l'a rejointe en 15 min, mais gardée tant que
// l'expéditeur et le destinataire y sont (grosse playlist : bien plus de 15 min), 12 h au plus.
const LIFETIME_MS = 15 * 60 * 1000;
const ROOM_MAX_MS = 12 * 60 * 60 * 1000;

const CODE = /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/;
const SECRET = /^[0-9a-f]{64}$/;
const TOKEN = /^[0-9a-f]{32,64}$/;
const PRESENCE_TTL_MS = 60 * 60 * 1000;
const JOURNAL_TTL_MS = 60 * 24 * 3600_000;
/** Ancienne boîte (appareils en 0.5.12 et avant). */
const BOX_TTL_MS = 7 * 24 * 3600_000;
const IDLE_TTL_MS = 365 * 24 * 3600_000;
/** Demandes, accords et retraits acceptés d'un même expéditeur, par heure. */
const MESSAGES_PER_HOUR = 30;
/** Clé publique du profil (messages chiffrés de bout en bout). */
const PUBLIC_KEY = /^[0-9a-f]{64}$/;
/** Message chiffré sur l'appareil : le relais n'en voit rien. */
const SEALED_MAX = 96 * 1024;
const BASE64 = /^[A-Za-z0-9+/=]+$/;
const ZONE_TTL_MS = 10 * 60 * 1000;
const MAX_INBOX = 50;
/** Mots (messagerie entre proches) en attente de lecture, en plus des demandes. */
const MAX_WORDS = 200;
const MAX_FRIENDS = 200;
// Une playlist jointe à un mot (300 morceaux décrits au plus) tient dans cette limite.
const MAX_BODY = 96 * 1024;

// Ancien compte (sauvegarde en ligne, abandonné en 0.5.14) : seulement relu pour la migration
// puis effacé ; morceaux de 1 Mo au plus, 20 Mo en tout (aussi pour l'état des appareils liés).
const ACCOUNT_KEY = /^[0-9a-f]{64}$/;
const CHUNK_MAX = 1024 * 1024;
const MAX_CHUNKS = 20;
const TRIES_PER_HOUR = 10;
const UPLOAD_ID = /^[0-9a-f]{32}$/;

// Colis : identifiant tiré au hasard par l'expéditeur ; 40 morceaux de 1 Mo (base64) au plus.
const PARCEL_ID = /^[0-9a-f]{32}$/;
const PARCEL_CHUNKS = 40;
const PARCEL_TTL_MS = 7 * 24 * 3600_000;

// Avis : types (comme le formulaire de l'appli) et taille d'un envoi (3 captures réduites).
const AVIS_KINDS = ["bug", "suggestion", "idee", "avis", "autre"];
const AVIS_MAX_BODY = 5 * 1024 * 1024;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS },
  });
}

async function readJson(request, max = MAX_BODY) {
  const text = await request.text();
  if (text.length > max) throw new Error("trop long");
  return text ? JSON.parse(text) : {};
}

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// --- Notifications poussées (#22) -------------------------------------------------------
// Sans la clé de compte de service (secret Wrangler FCM_SERVICE_ACCOUNT), ces fonctions ne
// font rien : la vérification périodique (ProchesService, appli Android) reste le seul moyen
// de recevoir un message appli fermée, comme avant.
const FCM_TOKEN = /^[A-Za-z0-9_:.-]{50,400}$/;
/** Appareils liés au plus par profil (comme MAX_FRIENDS, pour ne pas faire grossir le stockage
 * d'un profil sans limite). */
const MAX_FCM_TOKENS = 10;

function base64url(bytes) {
  let bin = "";
  for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToArrayBuffer(pem) {
  const b64 = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

/** Jeton d'accès Google (compte de service), gardé en mémoire tant qu'il est valide : un par
 * isolate Cloudflare, ce qui suffit à ne pas le redemander à chaque message. */
let fcmAccessToken = null;

async function fcmAccessTokenFor(serviceAccount) {
  const now = Math.floor(Date.now() / 1000);
  if (fcmAccessToken && fcmAccessToken.exp > now + 60) return fcmAccessToken.token;
  const header = base64url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = base64url(
    new TextEncoder().encode(
      JSON.stringify({
        iss: serviceAccount.client_email,
        scope: "https://www.googleapis.com/auth/firebase.messaging",
        aud: "https://oauth2.googleapis.com/token",
        iat: now,
        exp: now + 3600,
      }),
    ),
  );
  const unsigned = `${header}.${claims}`;
  const key = await crypto.subtle.importKey("pkcs8", pemToArrayBuffer(serviceAccount.private_key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = base64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)));
  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${unsigned}.${signature}`,
  });
  if (!resp.ok) throw new Error("Jeton Google refusé");
  const data = await resp.json();
  fcmAccessToken = { token: data.access_token, exp: now + (Number(data.expires_in) || 3600) };
  return fcmAccessToken.token;
}

/** Pousse une notification (titre + corps en clair, jamais le contenu déchiffré d'un mot) à
 * des jetons FCM déjà validés par leur forme. Renvoie ceux que FCM a refusés (appli
 * désinstallée, par exemple : code `UNREGISTERED`), à oublier par l'appelant. */
async function notifierPoussee(env, jetons, titre, corps) {
  if (!env.FCM_SERVICE_ACCOUNT || !jetons.length) return [];
  let compte;
  let acces;
  try {
    compte = JSON.parse(env.FCM_SERVICE_ACCOUNT);
    acces = await fcmAccessTokenFor(compte);
  } catch {
    return [];
  }
  const url = `https://fcm.googleapis.com/v1/projects/${compte.project_id}/messages:send`;
  const refuses = [];
  for (const jeton of jetons) {
    let resp;
    try {
      resp = await fetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${acces}`, "content-type": "application/json" },
        body: JSON.stringify({
          // Message de données seul : l'appli Android le reçoit même fermée, relit le journal
          // et montre une seule notification (nom du proche, nombre de messages), sans doublon
          // avec la vérification de secours. Titre et corps servent si cette relecture échoue.
          message: { token: jeton, data: { type: "proches", titre, corps }, android: { priority: "high" } },
        }),
      });
    } catch {
      continue;
    }
    if (resp.status === 404 || resp.status === 400) {
      const detail = await resp.json().catch(() => null);
      if (detail?.error?.details?.some((d) => d.errorCode === "UNREGISTERED")) refuses.push(jeton);
    }
  }
  return refuses;
}

function clean(text, max) {
  if (typeof text !== "string") return "";
  // Sans caractères de contrôle (sauts de ligne, tabulations…).
  return [...text].filter((c) => c.charCodeAt(0) >= 0x20).join("").trim().slice(0, max);
}

/** Texte d'un message : les retours à la ligne restent (trois au plus d'affilée). */
function cleanText(text, max) {
  if (typeof text !== "string") return "";
  const kept = [...text.replace(/\r\n?/g, "\n")].filter((c) => c === "\n" || c.charCodeAt(0) >= 0x20).join("");
  return kept.replace(/\n{4,}/g, "\n\n\n").trim().slice(0, max);
}

/** Petite photo de profil (data URL JPEG/PNG/WebP, 24 Ko au plus). */
function cleanAvatar(value) {
  return typeof value === "string" && value.length <= 24 * 1024 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value)
    ? value
    : null;
}

/** Morceau ou playlist joint à un mot (décrits, jamais de fichier). */
function cleanPiece(p) {
  if (!p || typeof p !== "object") return null;
  const track = (t) => ({ titre: clean(t?.titre, 200), artiste: clean(t?.artiste, 200), album: clean(t?.album, 200) });
  if (p.type === "morceau") {
    const t = track(p);
    return t.titre ? { type: "morceau", ...t } : null;
  }
  if (p.type === "playlist") {
    const morceaux = (Array.isArray(p.morceaux) ? p.morceaux : []).slice(0, 300).map(track).filter((t) => t.titre);
    return morceaux.length ? { type: "playlist", nom: clean(p.nom, 80) || "Playlist", morceaux } : null;
  }
  return null;
}

function cleanPresence(p) {
  if (!p || typeof p !== "object") return null;
  return {
    title: clean(p.title, 200),
    artist: clean(p.artist, 200),
    album: clean(p.album, 200),
    playing: !!p.playing,
    duration: Number.isFinite(p.duration) ? Math.max(0, Math.min(p.duration, 86400)) : 0,
    position: Number.isFinite(p.position) ? Math.max(0, Math.min(p.position, 86400)) : 0,
    at: Date.now(),
  };
}

function profile(env, code) {
  return env.PROFILS.get(env.PROFILS.idFromName(code));
}

/** Ville (ou région) vue par Cloudflare : la zone d'un annuaire. */
function zoneOf(request) {
  const cf = request.cf ?? {};
  const place = cf.city || cf.region || cf.colo;
  if (!cf.country || !place) return null;
  return { key: `${cf.country}:${place}`.toLowerCase(), label: place };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === "/") {
      return new Response("Relais Music Player\n", { headers: { "content-type": "text/plain; charset=utf-8" } });
    }

    const salle = url.pathname.match(/^\/v1\/salle\/([^/]+)$/);
    if (salle) {
      if (!ROOM.test(salle[1])) return new Response("Salle inconnue", { status: 404 });
      if (request.headers.get("Upgrade") !== "websocket") return new Response("WebSocket attendu", { status: 426 });
      if (!ROLES.has(url.searchParams.get("role"))) return new Response("Rôle inconnu", { status: 400 });
      return env.SALLES.get(env.SALLES.idFromName(salle[1])).fetch(request);
    }

    try {
      const profil = url.pathname.match(/^\/v1\/profil\/([^/]+)\/([a-z]+)$/);
      if (profil) {
        if (!CODE.test(profil[1])) return json({ erreur: "Code inconnu" }, 404);
        // Demande, accord ou retrait : l'expéditeur prouve qu'il est bien le propriétaire du
        // profil qu'il annonce, sans quoi n'importe qui pourrait agir en son nom.
        if (profil[2] === "message" && request.method === "POST") {
          const body = await readJson(request);
          if (body.type !== "mot") {
            if (!CODE.test(body.de ?? "") || !SECRET.test(body.preuve ?? "")) return json({ erreur: "Mettez Music Player à jour pour ajouter des proches." }, 403);
            const check = await profile(env, body.de).fetch(
              new Request(`https://profil/v1/profil/${body.de}/verifier`, { method: "POST", body: JSON.stringify({ secret: body.preuve }) }),
            );
            if (!check.ok) return json({ erreur: "Expéditeur non reconnu" }, 403);
            delete body.preuve;
          }
          return await profile(env, profil[1]).fetch(new Request(request.url, { method: "POST", body: JSON.stringify(body) }));
        }
        return await profile(env, profil[1]).fetch(request);
      }

      // Statut de plusieurs amis d'un coup : { amis: [{ code, token }], lecteur }.
      if (url.pathname === "/v1/amis" && request.method === "POST") {
        const body = await readJson(request);
        const list = Array.isArray(body.amis) ? body.amis.slice(0, MAX_FRIENDS) : [];
        if (!CODE.test(body.lecteur ?? "")) return json({ erreur: "Lecteur inconnu" }, 400);
        const results = await Promise.all(
          list
            .filter((f) => CODE.test(f?.code ?? "") && TOKEN.test(f?.token ?? ""))
            .map(async (f) => {
              const response = await profile(env, f.code).fetch(
                new Request(`https://profil/v1/profil/${f.code}/lire`, {
                  method: "POST",
                  body: JSON.stringify({ lecteur: body.lecteur, token: f.token }),
                }),
              );
              return response.ok ? { code: f.code, ...(await response.json()) } : { code: f.code, refuse: true };
            }),
        );
        return json({ amis: results });
      }

      // Colis : seul le propriétaire d'un profil en dépose (preuve : son secret) ; la lecture
      // ne demande que l'identifiant, inutile sans la clé du message.
      const colis = url.pathname.match(/^\/v1\/colis\/([^/]+)\/([a-z]+)$/);
      if (colis && request.method === "POST") {
        if (!PARCEL_ID.test(colis[1])) return json({ erreur: "Colis inconnu" }, 404);
        const body = await readJson(request, CHUNK_MAX + 4096);
        if (colis[2] === "deposer" || colis[2] === "effacer") {
          if (!CODE.test(body.de ?? "") || !SECRET.test(body.secret ?? "")) return json({ erreur: "Expéditeur non reconnu" }, 403);
          const check = await profile(env, body.de).fetch(
            new Request(`https://profil/v1/profil/${body.de}/verifier`, { method: "POST", body: JSON.stringify({ secret: body.secret }) }),
          );
          if (!check.ok) return json({ erreur: "Expéditeur non reconnu" }, 403);
          delete body.secret;
        }
        return await env.COLIS.get(env.COLIS.idFromName(colis[1])).fetch(new Request(`https://colis/${colis[2]}`, { method: "POST", body: JSON.stringify(body) }));
      }

      // « Un avis ? » : dépôt public, lecture réservée au code administrateur (AVIS_ADMIN).
      const avis = url.pathname.match(/^\/v1\/avis(?:\/([a-z]+))?$/);
      if (avis && request.method === "POST") {
        const stub = env.AVIS.get(env.AVIS.idFromName("avis"));
        if (avis[1]) {
          // Administration : le code est vérifié ici, l'objet ne voit que le résultat.
          const body = await readJson(request);
          // Seule l'empreinte du code est connue du relais (wrangler.toml, AVIS_ADMIN_SHA256).
          const ok = !!env.AVIS_ADMIN_SHA256 && typeof body.admin === "string" && (await sha256(body.admin.trim())) === env.AVIS_ADMIN_SHA256;
          if (!ok) return json({ erreur: "Code administrateur incorrect" }, 403);
          return stub.fetch(new Request(`https://avis/${avis[1]}`, { method: "POST", body: JSON.stringify(body) }));
        }
        const visitor = await sha256(`${request.headers.get("cf-connecting-ip") ?? "?"}|avis`);
        const text = await request.text();
        if (text.length > AVIS_MAX_BODY) return json({ erreur: "Captures trop lourdes" }, 413);
        return stub.fetch(new Request(`https://avis/deposer?v=${visitor}`, { method: "POST", body: text }));
      }

      if (url.pathname === "/v1/zone") {
        const zone = zoneOf(request);
        if (!zone) return json({ zone: null, profils: [] });
        const stub = env.ZONES.get(env.ZONES.idFromName(zone.key));
        if (request.method === "GET") {
          const response = await stub.fetch(new Request("https://zone/liste"));
          return json({ zone: zone.label, profils: (await response.json()).profils });
        }
        if (request.method === "POST") {
          // Annonce (ou retrait) d'un profil : le relais vérifie qu'il appartient bien à
          // l'appareil (secret du profil) avant de l'inscrire.
          const body = await readJson(request);
          if (!CODE.test(body.code ?? "") || !SECRET.test(body.secret ?? "")) return json({ erreur: "Profil inconnu" }, 400);
          const check = await profile(env, body.code).fetch(
            new Request(`https://profil/v1/profil/${body.code}/verifier`, { method: "POST", body: JSON.stringify({ secret: body.secret }) }),
          );
          if (!check.ok) return json({ erreur: "Profil inconnu" }, 403);
          const card = await check.json();
          await stub.fetch(
            new Request("https://zone/annonce", { method: "POST", body: JSON.stringify({ ...card, visible: body.visible !== false }) }),
          );
          return json({ zone: zone.label });
        }
      }
      return json({ erreur: "Introuvable" }, 404);
    } catch {
      return json({ erreur: "Requête invalide" }, 400);
    }
  },
};

export class Salle {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    const role = new URL(request.url).searchParams.get("role");
    if (this.state.getWebSockets(role).length > 0) return new Response("Place déjà prise", { status: 409 });
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server, [role]);
    if (!(await this.state.storage.get("ouverte"))) await this.state.storage.put("ouverte", Date.now());
    await this.state.storage.setAlarm(Date.now() + LIFETIME_MS);
    if (this.state.getWebSockets("envoi").length && this.state.getWebSockets("reception").length) {
      for (const ws of this.state.getWebSockets()) ws.send(JSON.stringify({ type: "pret" }));
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, message) {
    const [role] = this.state.getTags(ws);
    const other = this.state.getWebSockets(role === "envoi" ? "reception" : "envoi")[0];
    if (other) other.send(message);
  }

  webSocketClose(ws) {
    for (const other of this.state.getWebSockets()) {
      if (other !== ws) other.close(1000, "Correspondant parti");
    }
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }

  async alarm() {
    // Transfert en cours (les deux appareils sont là) : la salle reste ouverte.
    const opened = (await this.state.storage.get("ouverte")) ?? Date.now();
    const both = this.state.getWebSockets("envoi").length > 0 && this.state.getWebSockets("reception").length > 0;
    if (both && Date.now() - opened < ROOM_MAX_MS) {
      await this.state.storage.setAlarm(Date.now() + LIFETIME_MS);
      return;
    }
    for (const ws of this.state.getWebSockets()) ws.close(1000, "Délai dépassé");
    await this.state.storage.delete("ouverte");
  }
}

/** Profil d'un appareil : carte publique (nom, photo), statut d'écoute, demandes, amis. */
export class Profil {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  /** Pousse une notification (FCM) aux appareils liés de ce profil ; sans effet si aucun
   * appareil n'en a donné (pas de services Google, ou push pas encore activé) ou sans la clé
   * de compte de service (`notifierPoussee`). Les jetons refusés sont oubliés. */
  async pousser(titre, corps) {
    const jetons = (await this.state.storage.get("fcm")) ?? [];
    if (!jetons.length) return;
    const refuses = await notifierPoussee(this.env, jetons.map((j) => j.jeton), titre, corps);
    if (refuses.length) await this.state.storage.put("fcm", jetons.filter((j) => !refuses.includes(j.jeton)));
  }

  /** Nom affiché dans la notification : la carte publique de l'expéditeur (jamais le contenu,
   * chiffré de bout en bout, que le relais ne peut pas lire). */
  async pousserMot(de) {
    const carte = await profile(this.env, de).fetch(new Request(`https://profil/v1/profil/${de}/carte`));
    const nom = carte.ok ? (await carte.json())?.nom : null;
    await this.pousser("Nouveau message", `${nom || "Un proche"} vous a écrit.`);
  }

  /** La notification part après la réponse : son échec (Google indisponible, carte introuvable)
   * ne doit jamais faire croire à l'appli que le message, déjà rangé, n'est pas parti. */
  notifier(tache) {
    this.state.waitUntil(tache.catch((erreur) => console.error("Notification non envoyée :", erreur)));
  }

  async owner(secret) {
    const hash = await this.state.storage.get("secret");
    const ok = !!hash && SECRET.test(secret ?? "") && hash === (await sha256(secret));
    if (ok) {
      // Dernière activité (une écriture par jour au plus) : voir `alarm`.
      const now = Date.now();
      if (now - ((await this.state.storage.get("vu")) ?? 0) > 24 * 3600_000) {
        await this.state.storage.put("vu", now);
        await this.planPurge();
      }
    }
    return ok;
  }

  /** Prochain effacement programmé : statut, journal, ancienne boîte, profil inactif. */
  async planPurge() {
    const storage = this.state.storage;
    const now = Date.now();
    const times = [((await storage.get("vu")) ?? now) + IDLE_TTL_MS];
    const statut = await storage.get("statut");
    if (statut) times.push(statut.at + PRESENCE_TTL_MS);
    const journal = (await storage.get("journal")) ?? [];
    if (journal.length) times.push(journal[0].at + JOURNAL_TTL_MS);
    const inbox = (await storage.get("boite")) ?? [];
    if (inbox.length) times.push(inbox[0].at + BOX_TTL_MS);
    const next = Math.max(Math.min(...times), now + 60_000);
    const planned = await storage.getAlarm();
    if (planned === null || planned > next || planned < now) await storage.setAlarm(next);
  }

  /** Ce qui a dépassé sa durée de conservation est réellement effacé. */
  async alarm() {
    const storage = this.state.storage;
    const now = Date.now();
    const seen = await storage.get("vu");
    if (seen !== undefined && now - seen >= IDLE_TTL_MS) {
      await storage.deleteAll();
      return;
    }
    const statut = await storage.get("statut");
    if (statut && now - statut.at >= PRESENCE_TTL_MS) await storage.delete("statut");
    const journal = await storage.get("journal");
    if (journal) await storage.put("journal", journal.filter((e) => now - e.at < JOURNAL_TTL_MS));
    const inbox = await storage.get("boite");
    if (inbox) await storage.put("boite", inbox.filter((e) => now - e.at < BOX_TTL_MS));
    await storage.delete("limites");
    await this.planPurge();
  }

  async card() {
    const card = await this.state.storage.get("carte");
    return card ?? null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const [, code, action] = url.pathname.match(/^\/v1\/profil\/([^/]+)\/([a-z]+)$/) ?? [];
    const storage = this.state.storage;

    // Carte publique : recherche d'un profil par son code.
    if (action === "carte" && request.method === "GET") {
      const card = await this.card();
      return card ? json(card) : json({ erreur: "Aucun profil avec ce code" }, 404);
    }
    if (request.method !== "POST") return json({ erreur: "Introuvable" }, 404);
    const body = await readJson(request, action === "envoyer" || action === "synchroenvoi" ? CHUNK_MAX + 4096 : MAX_BODY);

    switch (action) {
      // Création (premier appareil qui présente ce code) ou mise à jour du nom et de la photo.
      case "profil": {
        const hash = await storage.get("secret");
        if (!SECRET.test(body.secret ?? "")) return json({ erreur: "Secret invalide" }, 400);
        if (hash && hash !== (await sha256(body.secret))) return json({ erreur: "Code déjà pris" }, 409);
        if (!hash) await storage.put("secret", await sha256(body.secret));
        const card = { code, nom: clean(body.nom, 40) || "Music Player", avatar: cleanAvatar(body.avatar), cle: PUBLIC_KEY.test(body.cle ?? "") ? body.cle : null };
        await storage.put("carte", card);
        if (!hash) await storage.put("vu", Date.now());
        await this.planPurge();
        return json(card);
      }
      case "verifier": {
        if (!(await this.owner(body.secret))) return json({ erreur: "Refusé" }, 403);
        return json(await this.card());
      }
      // Ce que le profil écoute (null : rien, ou partage coupé).
      case "statut": {
        if (!(await this.owner(body.secret))) return json({ erreur: "Refusé" }, 403);
        const presence = cleanPresence(body.statut);
        if (presence) {
          await storage.put("statut", presence);
          await this.planPurge();
        } else {
          await storage.delete("statut");
        }
        return json({ ok: true });
      }
      // Lecture du statut par un ami autorisé.
      case "lire": {
        const grants = (await storage.get("amis")) ?? {};
        const expected = grants[body.lecteur];
        if (!expected || !TOKEN.test(body.token ?? "") || expected !== (await sha256(body.token))) {
          return json({ erreur: "Refusé" }, 403);
        }
        let statut = (await storage.get("statut")) ?? null;
        if (statut && Date.now() - statut.at > PRESENCE_TTL_MS) statut = null;
        return json({ carte: await this.card(), statut });
      }
      // Autorise (ou retire) un ami à lire le statut, avec le jeton qui lui est donné.
      case "autoriser":
      case "retirer": {
        if (!(await this.owner(body.secret)) || !CODE.test(body.lecteur ?? "")) return json({ erreur: "Refusé" }, 403);
        const grants = (await storage.get("amis")) ?? {};
        if (action === "autoriser") {
          if (!TOKEN.test(body.token ?? "")) return json({ erreur: "Jeton invalide" }, 400);
          if (!grants[body.lecteur] && Object.keys(grants).length >= MAX_FRIENDS) return json({ erreur: "Trop d'amis" }, 400);
          grants[body.lecteur] = await sha256(body.token);
        } else {
          delete grants[body.lecteur];
        }
        await storage.put("amis", grants);
        return json({ ok: true });
      }
      // Message déposé par un autre profil : demande d'ami, accord, ou retrait.
      case "message": {
        if (!(await storage.get("secret"))) return json({ erreur: "Aucun profil avec ce code" }, 404);
        if (!CODE.test(body.de ?? "") || body.de === code) return json({ erreur: "Expéditeur inconnu" }, 400);
        // Mot d'un proche (texte, morceau ou playlist) : seulement d'un ami autorisé, qui le
        // prouve avec le jeton reçu au moment de l'ajout.
        if (body.type === "mot") {
          const grants = (await storage.get("amis")) ?? {};
          if (!grants[body.de] || !TOKEN.test(body.token ?? "") || grants[body.de] !== (await sha256(body.token))) {
            return json({ erreur: "Réservé à vos proches" }, 403);
          }
          const chiffre = typeof body.chiffre === "string" && body.chiffre.length <= SEALED_MAX && BASE64.test(body.chiffre) ? body.chiffre : null;
          const texte = chiffre ? "" : cleanText(body.texte, 1000);
          const piece = chiffre ? null : cleanPiece(body.piece);
          if (!chiffre && !texte && !piece) return json({ erreur: "Message vide" }, 400);
          const entry = { type: "mot", de: body.de, texte, piece, chiffre, at: Date.now() };
          await this.toInbox(entry, MAX_WORDS);
          await this.toJournal(entry);
          this.notifier(this.pousserMot(body.de));
          return json({ ok: true });
        }
        if (!["demande", "accord", "retrait"].includes(body.type)) return json({ erreur: "Message inconnu" }, 400);
        if (body.type !== "retrait" && !TOKEN.test(body.token ?? "")) return json({ erreur: "Jeton invalide" }, 400);
        // Pas d'inondation : un expéditeur ne remplit pas le journal d'un autre.
        const limits = (await storage.get("limites")) ?? {};
        const now = Date.now();
        for (const [k, v] of Object.entries(limits)) if (now - v.since > 3600_000) delete limits[k];
        const sent = limits[body.de] ?? { n: 0, since: now };
        if (sent.n >= MESSAGES_PER_HOUR) return json({ erreur: "Trop de demandes : réessayez dans une heure." }, 429);
        limits[body.de] = { n: sent.n + 1, since: sent.since };
        await storage.put("limites", limits);
        const entry = {
          type: body.type,
          de: body.de,
          nom: clean(body.nom, 40),
          avatar: cleanAvatar(body.avatar),
          token: body.type === "retrait" ? null : body.token,
          at: Date.now(),
        };
        await this.toInbox(entry, MAX_INBOX, (m) => !(m.de === body.de && m.type === body.type));
        await this.toJournal(entry);
        if (body.type === "demande") this.notifier(this.pousser("Demande de proche", `${entry.nom || "Quelqu'un"} souhaite devenir proche.`));
        if (body.type === "accord") this.notifier(this.pousser("Proche accepté", `${entry.nom || "Quelqu'un"} a accepté votre demande.`));
        return json({ ok: true });
      }
      // Jeton FCM d'un appareil lié : enregistré (ou renouvelé) pour recevoir les push de ce
      // profil ; retiré quand l'appareil désactive les notifications instantanées, se délie,
      // ou que le propriétaire efface ses données (storage.deleteAll couvre déjà ce dernier cas).
      case "fcm": {
        if (!(await this.owner(body.secret))) return json({ erreur: "Refusé" }, 403);
        if (!FCM_TOKEN.test(body.jeton ?? "")) return json({ erreur: "Jeton invalide" }, 400);
        const jetons = ((await storage.get("fcm")) ?? []).filter((j) => j.jeton !== body.jeton);
        jetons.push({ jeton: body.jeton, at: Date.now() });
        await storage.put("fcm", jetons.slice(-MAX_FCM_TOKENS));
        return json({ ok: true });
      }
      case "fcmretirer": {
        if (!(await this.owner(body.secret))) return json({ erreur: "Refusé" }, 403);
        const jetons = ((await storage.get("fcm")) ?? []).filter((j) => j.jeton !== body.jeton);
        await storage.put("fcm", jetons);
        return json({ ok: true });
      }
      // Journal (plusieurs appareils sur un même profil) : messages reçus et ce que font les
      // appareils du propriétaire, lus par chacun à son rythme (rien n'est effacé à la lecture).
      case "journal": {
        if (!(await this.owner(body.secret))) return json({ erreur: "Refusé" }, 403);
        const depuis = Number(body.depuis) || 0;
        const journal = (await storage.get("journal")) ?? [];
        return json({ entrees: journal.filter((e) => e.at >= depuis).slice(0, 500) });
      }
      // Entrée écrite par un appareil du propriétaire : ami ajouté ou oublié, demande envoyée,
      // mot envoyé (les autres appareils s'y mettent à jour).
      case "ecrire": {
        if (!(await this.owner(body.secret))) return json({ erreur: "Refusé" }, 403);
        const e = body.entree ?? {};
        if (!["ami", "oubli", "attente", "envoye"].includes(e.type) || !CODE.test(e.code ?? "")) return json({ erreur: "Entrée invalide" }, 400);
        if (["ami", "attente"].includes(e.type) && !TOKEN.test(e.token ?? "")) return json({ erreur: "Jeton invalide" }, 400);
        await this.toJournal({
          type: e.type,
          moi: true,
          code: e.code,
          nom: clean(e.nom, 40),
          avatar: cleanAvatar(e.avatar),
          token: e.token ?? null,
          texte: cleanText(e.texte, 1000),
          piece: cleanPiece(e.piece),
          chiffre: typeof e.chiffre === "string" && e.chiffre.length <= SEALED_MAX && BASE64.test(e.chiffre) ? e.chiffre : null,
          at: Date.now(),
        });
        return json({ ok: true });
      }
      // Messages reçus (lus puis effacés par le propriétaire) : versions 0.5.12 et antérieures.
      case "boite": {
        if (!(await this.owner(body.secret))) return json({ erreur: "Refusé" }, 403);
        const inbox = (await storage.get("boite")) ?? [];
        if (inbox.length) await storage.put("boite", []);
        return json({ messages: inbox });
      }
      // Compte en ligne abandonné en 0.5.14 : plus de création ni d'envoi de sauvegarde.
      // Restent la lecture (migration d'un ancien compte vers les appareils liés) et l'effacement.
      // Récupération (autre appareil) : morceau `n` et description de la sauvegarde.
      case "recuperer": {
        if (!(await this.accountOk(body.cle, true))) return json({ erreur: "Code ou mot de passe incorrect" }, 403);
        const meta = await storage.get("sauvegarde");
        if (!meta) return json({ erreur: "Aucune sauvegarde en ligne pour ce compte" }, 404);
        const n = Number(body.n ?? 0);
        if (!Number.isInteger(n) || n < 0 || n >= meta.total) return json({ erreur: "Morceau inconnu" }, 400);
        return json({ total: meta.total, at: meta.at, data: (await storage.get(`sauvegarde:${n}`)) ?? "" });
      }
      // Tout ce que le relais garde de ce profil est effacé, tout de suite.
      case "effacer": {
        if (!(await this.owner(body.secret))) return json({ erreur: "Refusé" }, 403);
        await storage.deleteAlarm();
        await storage.deleteAll();
        return json({ ok: true });
      }
      // Ancien compte abandonné (0.5.14) : mot de passe et sauvegarde en ligne effacés.
      case "sanscompte": {
        if (!(await this.owner(body.secret))) return json({ erreur: "Refusé" }, 403);
        const meta = (await storage.get("sauvegarde")) ?? { total: 0 };
        for (let i = 0; i < meta.total; i++) await storage.delete(`sauvegarde:${i}`);
        for (let i = 0; i < MAX_CHUNKS; i++) await storage.delete(`envoi:${i}`);
        for (const key of ["sauvegarde", "compte", "essais"]) await storage.delete(key);
        return json({ ok: true });
      }
      // Appareils liés : état commun, chiffré sur les appareils (le relais n'en voit rien).
      case "synchroetat": {
        if (!(await this.owner(body.secret))) return json({ erreur: "Refusé" }, 403);
        return json({ version: (await storage.get("synchro"))?.version ?? null });
      }
      case "synchrolire": {
        if (!(await this.owner(body.secret))) return json({ erreur: "Refusé" }, 403);
        const meta = await storage.get("synchro");
        if (!meta) return json({ erreur: "Rien à synchroniser pour l'instant" }, 404);
        const n = Number(body.n ?? 0);
        if (!Number.isInteger(n) || n < 0 || n >= meta.total) return json({ erreur: "Morceau inconnu" }, 400);
        return json({ version: meta.version, total: meta.total, data: (await storage.get(`synchro:${meta.version}:${n}`)) ?? "" });
      }
      // Envoi morceau par morceau. Un seul envoi à la fois, et il n'aboutit que si personne n'a
      // publié entre-temps (`attendu`) : deux appareils ne peuvent ni se mélanger ni s'écraser.
      case "synchroenvoi": {
        if (!(await this.owner(body.secret))) return json({ erreur: "Refusé" }, 403);
        const n = Number(body.n);
        const total = Number(body.total);
        if (!UPLOAD_ID.test(body.envoi ?? "") || !Number.isInteger(total) || total < 1 || total > MAX_CHUNKS || !Number.isInteger(n) || n < 0 || n >= total) {
          return json({ erreur: "Sauvegarde trop volumineuse" }, 400);
        }
        if (typeof body.data !== "string" || body.data.length > CHUNK_MAX || !/^[A-Za-z0-9+/=]*$/.test(body.data)) {
          return json({ erreur: "Morceau invalide" }, 400);
        }
        const current = (await storage.get("synchro")) ?? null;
        if ((current?.version ?? null) !== (body.attendu ?? null)) return json({ erreur: "Un autre appareil vient de publier" }, 409);
        const running = await storage.get("synchroencours");
        if (running !== body.envoi) {
          // Nouvel envoi : ce qu'un envoi abandonné a laissé est retiré.
          if (n !== 0) return json({ erreur: "Envoi interrompu, recommencez" }, 409);
          if (running) for (let i = 0; i < MAX_CHUNKS; i++) await storage.delete(`synchro:${running}:${i}`);
          await storage.put("synchroencours", body.envoi);
        }
        await storage.put(`synchro:${body.envoi}:${n}`, body.data);
        if (n === total - 1) {
          for (let i = 0; i < total; i++) {
            if (typeof (await storage.get(`synchro:${body.envoi}:${i}`)) !== "string") return json({ erreur: "Morceau manquant, recommencez" }, 409);
          }
          // Publication d'un coup : la description pointe sur la nouvelle version.
          await storage.put("synchro", { version: body.envoi, total, at: Date.now() });
          await storage.delete("synchroencours");
          if (current) for (let i = 0; i < current.total; i++) await storage.delete(`synchro:${current.version}:${i}`);
          return json({ ok: true, version: body.envoi });
        }
        return json({ ok: true });
      }
      default:
        return json({ erreur: "Introuvable" }, 404);
    }
  }

  /** Ancienne boîte (0.5.12 et avant) : jamais pleine, les plus anciens messages partent. */
  async toInbox(entry, max, keep = () => true) {
    const inbox = ((await this.state.storage.get("boite")) ?? []).filter(keep);
    inbox.push(entry);
    await this.state.storage.put("boite", inbox.slice(-max));
  }

  /** Journal du profil : 60 jours, 2 000 entrées au plus. */
  async toJournal(entry) {
    const now = Date.now();
    const journal = ((await this.state.storage.get("journal")) ?? []).filter((e) => now - e.at < 60 * 24 * 3600_000);
    // Photos laissées à la carte du profil ; 1,5 Mo au plus (une valeur en a 2 chez Cloudflare).
    journal.push({ id: crypto.randomUUID(), ...entry, avatar: null });
    let kept = journal.slice(-2000);
    while (kept.length > 1 && JSON.stringify(kept).length > 1_500_000) kept = kept.slice(1);
    await this.state.storage.put("journal", kept);
    await this.planPurge();
  }

  /** Mot de passe du compte prouvé par `cle` ; `counted` : essai décompté (10 ratés par heure). */
  async accountOk(cle, counted = false) {
    const storage = this.state.storage;
    const expected = await storage.get("compte");
    if (!expected) return false;
    const now = Date.now();
    let tries = (await storage.get("essais")) ?? { n: 0, since: now };
    if (now - tries.since > 3600_000) tries = { n: 0, since: now };
    if (counted && tries.n >= TRIES_PER_HOUR) return false;
    const ok = ACCOUNT_KEY.test(cle ?? "") && expected === (await sha256(cle));
    if (!ok && counted) await storage.put("essais", { n: tries.n + 1, since: tries.since });
    return ok;
  }
}

/** Colis : morceaux chiffrés d'un son joint à un message, gardés 7 jours au plus. */
export class Colis {
  constructor(state) {
    this.state = state;
  }

  async alarm() {
    await this.state.storage.deleteAll();
  }

  async fetch(request) {
    const storage = this.state.storage;
    const action = new URL(request.url).pathname.slice(1);
    const body = JSON.parse(await request.text());
    const meta = await storage.get("meta");

    if (action === "deposer") {
      const n = Number(body.n);
      const total = Number(body.total);
      if (!Number.isInteger(n) || !Number.isInteger(total) || total < 1 || total > PARCEL_CHUNKS || n < 0 || n >= total) return json({ erreur: "Colis invalide" }, 400);
      if (typeof body.data !== "string" || !body.data || body.data.length > CHUNK_MAX || !BASE64.test(body.data)) return json({ erreur: "Morceau invalide" }, 400);
      if (meta && (meta.de !== body.de || meta.total !== total)) return json({ erreur: "Colis déjà pris" }, 409);
      if (!meta && n !== 0) return json({ erreur: "Colis inconnu", recus: 0 }, 409);
      const state = meta ?? { de: body.de, total, recus: 0, at: Date.now() };
      // Reprise après une coupure : un morceau déjà reçu est ignoré, un trou est refusé.
      if (n < state.recus) return json({ recus: state.recus, total });
      if (n !== state.recus) return json({ erreur: "Morceau hors d'ordre", recus: state.recus }, 409);
      await storage.put(`m${n}`, body.data);
      state.recus = n + 1;
      await storage.put("meta", state);
      if (!meta) await storage.setAlarm(Date.now() + PARCEL_TTL_MS);
      return json({ recus: state.recus, total });
    }
    if (!meta) return json({ erreur: "Ce son n'est plus disponible (gardé 7 jours)." }, 404);
    if (action === "etat") return json({ recus: meta.recus, total: meta.total, complet: meta.recus === meta.total });
    if (action === "lire") {
      const n = Number(body.n);
      if (meta.recus !== meta.total) return json({ erreur: "Envoi pas encore terminé" }, 409);
      if (!Number.isInteger(n) || n < 0 || n >= meta.total) return json({ erreur: "Morceau inconnu" }, 400);
      return json({ data: await storage.get(`m${n}`), total: meta.total });
    }
    if (action === "effacer") {
      if (meta.de !== body.de) return json({ erreur: "Refusé" }, 403);
      await storage.deleteAll();
      return json({ ok: true });
    }
    return json({ erreur: "Introuvable" }, 404);
  }
}

/** Annuaire d'une ville : profils qui ont choisi d'y être visibles (10 minutes par annonce). */
/** Avis des utilisateurs (« Un avis ? ») : gardés ici, lus dans l'appli par l'administrateur. */
export class Avis {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const storage = this.state.storage;
    const index = (await storage.get("index")) ?? [];
    const action = url.pathname.slice(1);

    if (action === "deposer") {
      // Limite d'envois : 10 avis par heure et par adresse (empreinte, jamais l'adresse elle-même).
      const visitor = url.searchParams.get("v") ?? "?";
      const now = Date.now();
      const rate = (await storage.get("envois")) ?? {};
      for (const [k, v] of Object.entries(rate)) if (now - v.since > 3600_000) delete rate[k];
      const mine = rate[visitor] ?? { n: 0, since: now };
      if (mine.n >= 10) return json({ erreur: "Merci pour tous ces retours ! Réessayez dans une heure." }, 429);
      let body;
      try {
        body = JSON.parse(await request.text());
      } catch {
        return json({ erreur: "Requête invalide" }, 400);
      }
      const kind = AVIS_KINDS.includes(body.kind) ? body.kind : null;
      const message = cleanText(String(body.message ?? ""), 3000);
      if (!kind) return json({ erreur: "Choisissez le type de retour.", field: "kind" }, 400);
      if (message.length < 5) return json({ erreur: "Écrivez au moins quelques mots.", field: "message" }, 400);
      const contact = clean(body.contact, 160).toLowerCase();
      if (contact && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) {
        return json({ erreur: "Adresse e-mail invalide (ou laissez le champ vide).", field: "contact" }, 400);
      }
      const images = Array.isArray(body.images) ? body.images.slice(0, 3) : [];
      for (const img of images) {
        if (!["image/jpeg", "image/png", "image/webp"].includes(img?.type) || typeof img?.data !== "string" || img.data.length > 1_500_000 || !/^[A-Za-z0-9+/=]+$/.test(img.data)) {
          return json({ erreur: "Captures refusées : 3 images PNG, JPEG ou WebP au plus." }, 400);
        }
      }
      const id = crypto.randomUUID();
      for (const [n, img] of images.entries()) await storage.put(`img:${id}:${n}`, `data:${img.type};base64,${img.data}`);
      index.push({
        id,
        kind,
        message,
        name: clean(body.name, 60),
        contact,
        screen: clean(body.screen, 40),
        version: clean(body.version, 20),
        platform: clean(body.platform, 80),
        images: images.length,
        statut: "nouveau",
        at: now,
      });
      // 500 avis au plus : les plus anciens (et leurs captures) partent.
      while (index.length > 500) {
        const old = index.shift();
        for (let n = 0; n < old.images; n++) await storage.delete(`img:${old.id}:${n}`);
      }
      await storage.put("index", index);
      rate[visitor] = { n: mine.n + 1, since: mine.since };
      await storage.put("envois", rate);
      return json({ ok: true, message: "Votre retour est bien arrivé : il sera lu avec attention." });
    }

    const body = JSON.parse(await request.text());
    switch (action) {
      case "liste":
        return json({ avis: [...index].reverse() });
      // Nombre d'avis nouveaux (notifications) et date du plus récent.
      case "nouveaux": {
        const fresh = index.filter((a) => a.statut === "nouveau");
        return json({ nouveaux: fresh.length, dernier: fresh.at(-1) ?? null });
      }
      case "image": {
        const data = await storage.get(`img:${body.id}:${Number(body.n)}`);
        return data ? json({ data }) : json({ erreur: "Capture introuvable" }, 404);
      }
      case "statut": {
        const item = index.find((a) => a.id === body.id);
        if (!item || !["nouveau", "lu", "traite"].includes(body.statut)) return json({ erreur: "Avis introuvable" }, 404);
        item.statut = body.statut;
        await storage.put("index", index);
        return json({ ok: true });
      }
      case "supprimer": {
        const i = index.findIndex((a) => a.id === body.id);
        if (i < 0) return json({ erreur: "Avis introuvable" }, 404);
        const [old] = index.splice(i, 1);
        for (let n = 0; n < old.images; n++) await storage.delete(`img:${old.id}:${n}`);
        await storage.put("index", index);
        return json({ ok: true });
      }
      default:
        return json({ erreur: "Introuvable" }, 404);
    }
  }
}

export class Zone {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const now = Date.now();
    const entries = ((await this.state.storage.get("profils")) ?? []).filter((p) => now - p.at < ZONE_TTL_MS);
    if (url.pathname === "/liste") {
      return json({ profils: entries.slice(-100).map(({ code, nom, avatar }) => ({ code, nom, avatar })) });
    }
    if (url.pathname === "/annonce") {
      const card = await readJson(request);
      const kept = entries.filter((p) => p.code !== card.code);
      if (card.visible) kept.push({ code: card.code, nom: card.nom, avatar: card.avatar ?? null, at: now });
      await this.state.storage.put("profils", kept.slice(-500));
      return json({ ok: true });
    }
    return json({ erreur: "Introuvable" }, 404);
  }
}
