# Notifications poussées (Firebase Cloud Messaging) : ce que le propriétaire doit faire

But : recevoir un message de proche, une demande d'ami ou un envoi **appli fermée**, en
moins de 10 secondes, comme WhatsApp. Le relais pousse la notification par Firebase Cloud
Messaging (FCM, **gratuit**, sans carte bancaire). La vérification actuelle (« Notifications
instantanées ») reste en secours pour les téléphones sans services Google.

Déjà fait : la partie relais (PR #32 fusionnée, pas encore déployée). Il reste trois choses à
faire par toi (≈ 15 minutes), puis le branchement de l'appli Android est fait de mon côté.

---

## Étape 1 — Créer le projet Firebase (navigateur, compte Google)

1. Ouvre **https://console.firebase.google.com** (connecté au compte Google que tu veux
   garder comme propriétaire).
2. **« Créer un projet »** (ou « Ajouter un projet »).
   - Nom : `Music Player`.
   - **Google Analytics : désactivé** (interrupteur sur « Non »), puis « Créer le projet ».
3. Le projet est créé sur le plan **Spark (gratuit)**. Ne clique jamais sur « Passer au plan
   Blaze » : FCM n'en a pas besoin.

## Étape 2 — Déclarer l'appli Android et récupérer `google-services.json`

1. Dans le projet, page d'accueil : clique sur l'icône **Android** (« Ajouter une
   application »).
2. **Nom du package Android** : `dev.mahouna.musicplayer` (exactement, c'est l'identifiant
   de l'appli).
3. Surnom : `Music Player Android`. **Certificat SHA-1 : laisse vide** (inutile pour les
   notifications).
4. « Enregistrer l'application », puis **« Télécharger google-services.json »**.
5. Les étapes suivantes de l'assistant (SDK Gradle) : clique « Suivant » jusqu'au bout sans
   rien faire, c'est moi qui m'en occupe.
6. Range le fichier ici, sur ce PC :
   `C:\Users\Administrator\.music-player-android\google-services.json`
   (même dossier que la clé de signature, jamais dans le dépôt).

## Étape 3 — Clé du compte de service (pour le relais)

1. ⚙ (roue dentée, en haut à gauche) → **« Paramètres du projet »** → onglet
   **« Comptes de service »**.
2. Bouton **« Générer une nouvelle clé privée »** → « Générer la clé ». Un fichier JSON se
   télécharge (nom du genre `music-player-xxxx-firebase-adminsdk-....json`).
3. **C'est un secret** : ne l'envoie à personne, ne le colle dans aucun chat ni ticket.
   Range-le ici :
   `C:\Users\Administrator\.music-player-android\firebase-compte-service.json`
4. Vérifie, toujours dans « Paramètres du projet », onglet **« Cloud Messaging »** :
   la ligne **« API Firebase Cloud Messaging (V1) »** doit être **« Activée »**. Si elle dit
   « Désactivée », clique sur les « ⋮ » à droite → « Gérer l'API dans Google Cloud Console »
   → **« Activer »**. (L'ancienne « API Cloud Messaging (ancienne version) » peut rester
   désactivée.)

## Étape 4 — Me prévenir

Dis-moi simplement : **« Les deux fichiers sont dans .music-player-android »**. Rien d'autre à
copier ni à coller. Ensuite, avec ton accord à chaque fois :

1. Je branche l'appli Android (réception du jeton, envoi au relais, affichage de la
   notification, secours sans services Google) et je vérifie sur l'émulateur avec Play Store
   et sur ton Pixel.
2. Je pose les deux secrets (je ne les affiche jamais) :
   - GitHub Actions `GOOGLE_SERVICES_JSON` (pour que la CI construise l'APK avec Firebase) :
     `gh secret set GOOGLE_SERVICES_JSON --repo LoickAmg/Music-Player < fichier`
   - Relais `FCM_SERVICE_ACCOUNT` :
     `npx wrangler@4.160.0 secret put FCM_SERVICE_ACCOUNT` (dans `relay/`)
3. Je déploie le relais (`npx wrangler@4.160.0 deploy`) puis je publie une version.

Si tu préfères poser les secrets toi-même, ce sont exactement ces deux commandes, lancées
depuis `C:\Users\Administrator\projects\music-player` (la première) et
`C:\Users\Administrator\projects\music-player\relay` (la seconde, qui demande de coller le
contenu du fichier).

## Ce que voit Google, ce que voit le relais

- Le relais garde, avec le profil des Proches, le **jeton de notification** de chaque
  appareil (une suite de caractères, pas un numéro de téléphone) et le transmet à Google pour
  pousser la notification.
- La notification dit seulement « Nouveau message de X » : le contenu des messages reste
  chiffré de bout en bout, l'appli le déchiffre à l'ouverture.
- La politique de confidentialité de l'appli (Réglages → Mentions légales) sera complétée en
  même temps.

## En cas de souci

- « Créer un projet » demande un compte de facturation : tu es sur le mauvais écran, reviens
  à console.firebase.google.com (Firebase, pas Google Cloud).
- Clé perdue ou montrée par erreur : ⚙ → Paramètres → Comptes de service → « Gérer les
  autorisations du compte de service » → supprimer la clé, puis en générer une nouvelle.
