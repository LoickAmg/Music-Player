// Complète le projet Android généré par `tauri android init` (src-tauri/gen/android) :
// - permissions (musique du téléphone, service de lecture, notification) ;
// - activité principale : demande des permissions, bouton retour qui revient à la page
//   précédente (et, à la racine, met l'appli en arrière-plan sans couper la musique),
//   pont JavaScript vers la notification de lecture ;
// - service de lecture : notification et écran verrouillé avec précédent / lecture-pause /
//   suivant (session média Android, aussi pilotable par un casque Bluetooth) ;
// - icône adaptative propre (image entière dans la zone visible) et icône de notification ;
// - écran gardé allumé pendant la lecture des paroles ;
// - dimensions réelles des barres système, de l'encoche et de la charnière (pliables)
//   transmises à la page (--sa-top…), orientation : portrait sur les téléphones et les
//   écrans extérieurs des pliables, libre sur tablettes et pliables ouverts ;
// - « Ouvrir avec Music Player » pour les fichiers audio, et bibliothèque tenue à jour toute
//   seule quand la musique du téléphone change (téléchargement, copie, suppression) ;
// - mises à jour : vérification en arrière-plan (même appli fermée) avec notification
//   « Mettre à jour », téléchargement par le service de téléchargement d'Android ;
// - mise à jour depuis l'appli : téléchargement de l'APK de la dernière version GitHub puis
//   ouverture de l'installateur d'Android (installation par-dessus, même signature) ;
// - personnalisation : icône de l'écran d'accueil au choix (une « activity-alias » par
//   icône dessinée, une seule active), raccourci épinglé avec une photo de l'utilisateur,
//   mode sombre du téléphone transmis à la page (window.AndroidLook) ;
// - lecteur plein écran sur l'écran verrouillé (option, LockPlayer.kt) ;
// - téléchargement sur téléphone : Python (Chaquopy) et notre module mp_ytdlp.py, appelés
//   depuis Rust par JNI (YtDlpBridge, fetch/android.rs) ; yt-dlp lui-même est téléchargé et mis
//   à jour par l'appli (fetch/ytdlp_zip.rs).
// Lancé par la CI après `tauri android init` et `tauri icon`, avant `tauri android build`.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const root = path.resolve("src-tauri/gen/android/app/src/main");
if (!fs.existsSync(root)) {
  console.error("Projet Android introuvable : lance d'abord `npx tauri android init`.");
  process.exit(1);
}

function find(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = find(full, name);
      if (hit) return hit;
    } else if (entry.name === name) return full;
  }
  return null;
}

const activityPath = find(path.join(root, "java"), "MainActivity.kt");
if (!activityPath) {
  console.error("MainActivity.kt introuvable.");
  process.exit(1);
}
const generated = fs.readFileSync(activityPath, "utf8");
const pkg = generated.match(/^package\s+([\w.]+)/m)[1];
const edgeToEdge = generated.includes("enableEdgeToEdge");
const kotlinDir = path.dirname(activityPath);

// 1. Manifeste
const manifestPath = path.join(root, "AndroidManifest.xml");
let manifest = fs.readFileSync(manifestPath, "utf8");
const permissions = [
  '<uses-permission android:name="android.permission.READ_MEDIA_AUDIO" />',
  '<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />',
  // Suppression des doublons sur Android 9 et avant (ensuite : accord du système, MediaStore).
  '<uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />',
  '<uses-permission android:name="android.permission.WAKE_LOCK" />',
  '<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
  '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK" />',
  // Partage en cours écran éteint ou appli en arrière-plan (TransferService).
  '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />',
  // Notifications instantanées (option) : messages des proches appli fermée (ProchesService).
  '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_REMOTE_MESSAGING" />',
  '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
  // Lecteur sur l'écran verrouillé (option) : notification plein écran, seul moyen permis
  // d'ouvrir l'activité depuis l'arrière-plan quand l'écran s'éteint.
  '<uses-permission android:name="android.permission.USE_FULL_SCREEN_INTENT" />',
  '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />',
  '<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />',
  // Partage à proximité : sans ce verrou, la plupart des téléphones ignorent les annonces
  // mDNS des appareils voisins (nearby.rs).
  '<uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE" />',
];
for (const p of permissions) {
  const name = p.match(/android:name="([^"]+)"/)[1];
  if (!manifest.includes(`"${name}"`)) manifest = manifest.replace(/<application/, `${p}\n    <application`);
}
// Android 10 (Huawei Y8p) : accès classique aux fichiers par leur chemin.
if (!manifest.includes("requestLegacyExternalStorage")) {
  manifest = manifest.replace(/<application/, '<application android:requestLegacyExternalStorage="true"');
}
if (!manifest.includes(".MediaService")) {
  manifest = manifest.replace(
    /<\/application>/,
    `    <service android:name="${pkg}.MediaService" android:exported="false" android:foregroundServiceType="mediaPlayback" />\n    </application>`,
  );
}
if (!manifest.includes(".LockPlayerActivity")) {
  // Tâche à part (taskAffinity vide), hors des applis récentes : au déverrouillage, on revient
  // à ce qui était à l'écran, pas forcément à Music Player.
  manifest = manifest.replace(
    /<\/application>/,
    `    <activity android:name="${pkg}.LockPlayerActivity" android:exported="false" android:showWhenLocked="true" android:turnScreenOn="false" android:excludeFromRecents="true" android:taskAffinity="" android:launchMode="singleTask" android:screenOrientation="portrait" android:theme="@android:style/Theme.Material.NoActionBar" />
    </application>`,
  );
}
if (!manifest.includes(".ProchesService")) {
  manifest = manifest.replace(
    /<\/application>/,
    `    <service android:name="${pkg}.ProchesService" android:exported="false" android:foregroundServiceType="remoteMessaging" />
    </application>`,
  );
}
if (!manifest.includes(".PushService")) {
  // Notifications poussées (Firebase Cloud Messaging) : message reçu même appli fermée.
  manifest = manifest.replace(
    /<\/application>/,
    `    <service android:name="${pkg}.PushService" android:exported="false">
            <intent-filter><action android:name="com.google.firebase.MESSAGING_EVENT" /></intent-filter>
        </service>
    </application>`,
  );
}
if (!manifest.includes(".TransferService")) {
  manifest = manifest.replace(
    /<\/application>/,
    `    <service android:name="${pkg}.TransferService" android:exported="false" android:foregroundServiceType="dataSync" />
    </application>`,
  );
}
if (!manifest.includes("audio/*")) {
  // « Ouvrir avec » : fichiers audio venant du gestionnaire de fichiers, des
  // téléchargements, des messageries… (adresse content:// ou file://). Les archives de
  // partage (.mpshare, voir sharing.rs) sont des zip : pas de type MIME propre à elles, donc
  // on y ajoute application/zip et application/octet-stream (le type le plus souvent transmis
  // par les messageries pour une pièce jointe inconnue), filtrées par extension ensuite côté
  // page (App.vue::openFile), qui refuse tout fichier qui n'est ni un son ni une archive.
  const filter = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:scheme="content" />
                <data android:scheme="file" />
                <data android:mimeType="audio/*" />
                <data android:mimeType="application/ogg" />
                <data android:mimeType="application/x-flac" />
                <data android:mimeType="application/zip" />
                <data android:mimeType="application/json" />
                <data android:mimeType="application/octet-stream" />
            </intent-filter>
        </activity>`;
  manifest = manifest.replace(/<\/activity>/, filter);
}
// Appli de musique du téléphone : proposée quand le système ou une autre appli demande
// « l'appli musique » (bouton du casque, assistant, raccourcis).
if (!manifest.includes("android.intent.category.APP_MUSIC")) {
  manifest = manifest.replace(
    /<\/activity>/,
    `    <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.APP_MUSIC" />
                <category android:name="android.intent.category.DEFAULT" />
            </intent-filter>
        </activity>`,
  );
}
// Une seule instance de l'appli : un fichier ouvert depuis une autre appli arrive dans
// celle qui tourne déjà (onNewIntent) au lieu d'en lancer une deuxième.
if (!/android:launchMode=/.test(manifest)) {
  manifest = manifest.replace(/<activity\b/, '<activity android:launchMode="singleTask"');
}
if (!manifest.includes(".UpdateFileProvider")) {
  // Fournisseur propre (classe dérivée, nom unique) : aucun conflit possible avec un autre
  // FileProvider déclaré par Tauri ou un greffon.
  manifest = manifest.replace(
    /<\/application>/,
    `    <provider android:name="${pkg}.UpdateFileProvider" android:authorities="\${applicationId}.updates" android:exported="false" android:grantUriPermissions="true">
            <meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/update_paths" />
        </provider>
    </application>`,
  );
}
if (!manifest.includes(".ShareFileProvider")) {
  // Fournisseur dédié au partage (export .mpshare) : seul le cache de l'appli est exposé, et
  // ShareBridge n'y partage qu'un fichier préparé par l'appli.
  manifest = manifest.replace(
    /<\/application>/,
    `    <provider android:name="${pkg}.ShareFileProvider" android:authorities="\${applicationId}.shares" android:exported="false" android:grantUriPermissions="true">
            <meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/share_paths" />
        </provider>
    </application>`,
  );
}
if (!manifest.includes(".UpdateCheckJob")) {
  // Vérification des mises à jour en arrière-plan, bouton « Mettre à jour » des
  // notifications, et fin de téléchargement (même appli fermée).
  manifest = manifest.replace(
    /<\/application>/,
    `    <service android:name="${pkg}.UpdateCheckJob" android:permission="android.permission.BIND_JOB_SERVICE" android:exported="false" />
        <service android:name="${pkg}.AvisCheckJob" android:permission="android.permission.BIND_JOB_SERVICE" android:exported="false" />
        <service android:name="${pkg}.ProchesCheckJob" android:permission="android.permission.BIND_JOB_SERVICE" android:exported="false" />
        <receiver android:name="${pkg}.UpdateNowReceiver" android:exported="false" />
        <receiver android:name="${pkg}.UpdateDownloadedReceiver" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.DOWNLOAD_COMPLETE" />
            </intent-filter>
        </receiver>
    </application>`,
  );
}
// Icônes au choix : l'entrée du lanceur passe de l'activité à des alias (un par icône,
// seul « origine » actif d'office) ; l'appli active celui choisi dans la personnalisation.
const iconVariants = JSON.parse(fs.readFileSync(path.resolve("public/app-icons/variants.json"), "utf8")).map((v) => v.id);
if (!manifest.includes(".Icon_origine")) {
  // Bloc du lanceur de l'activité (avec, selon les versions de Tauri, la catégorie Android TV
  // et des commentaires) : le premier <intent-filter> qui cite LAUNCHER.
  manifest = manifest.replace(/\s*<intent-filter>(?:(?!<\/intent-filter>)[\s\S])*?android\.intent\.category\.LAUNCHER[\s\S]*?<\/intent-filter>/, "");
  const aliases = iconVariants
    .map((id) => {
      const icon = id === "origine" ? "@mipmap/ic_launcher" : `@mipmap/ic_alt_${id}`;
      const round = id === "origine" ? "@mipmap/ic_launcher_round" : `@mipmap/ic_alt_${id}`;
      return `    <activity-alias android:name="${pkg}.Icon_${id}" android:targetActivity="${pkg}.MainActivity" android:enabled="${id === "origine"}" android:exported="true" android:icon="${icon}" android:roundIcon="${round}" android:label="@string/app_name">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity-alias>`;
    })
    .join("\n    ");
  manifest = manifest.replace(/<\/application>/, `${aliases}\n    </application>`);
}
// Garde-fous : le lanceur ne passe que par les alias (sinon deux icônes), et il y en a bien.
const mainActivity = manifest.match(/<activity\s[\s\S]*?<\/activity>/)?.[0] ?? "";
if (mainActivity.includes("category.LAUNCHER") || !/<activity-alias[\s\S]*?category\.LAUNCHER/.test(manifest)) {
  console.error("Lanceur mal configuré : l'activité principale ne doit plus être dans le lanceur, les alias si.");
  process.exit(1);
}
fs.writeFileSync(manifestPath, manifest);

// 2. Activité principale
fs.writeFileSync(
  activityPath,
  `package ${pkg}

import android.Manifest
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.Intent
import android.content.res.Configuration
import android.database.ContentObserver
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject
${edgeToEdge ? "import androidx.activity.enableEdgeToEdge\n" : ""}import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : TauriActivity() {
  private var updates: UpdateBridge? = null
  private val main = Handler(Looper.getMainLooper())
  // Partage à proximité : annonces mDNS reçues tant que l'appli est à l'écran.
  private var multicast: WifiManager.MulticastLock? = null

  // Musique du téléphone modifiée (téléchargement, copie, suppression) : la page met la
  // bibliothèque à jour, quelques secondes après la dernière modification.
  private val notifyLibrary = Runnable { MediaCommands.libraryChanged() }
  private val mediaObserver = object : ContentObserver(main) {
    override fun onChange(selfChange: Boolean) {
      main.removeCallbacks(notifyLibrary)
      main.postDelayed(notifyLibrary, 4000)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
${edgeToEdge ? "    enableEdgeToEdge()\n" : ""}    super.onCreate(savedInstanceState)
    applyOrientation()
    // Lecture de la musique du téléphone et notification de lecture (demandées une fois).
    val wanted = mutableListOf(
      if (Build.VERSION.SDK_INT >= 33) Manifest.permission.READ_MEDIA_AUDIO
      else Manifest.permission.READ_EXTERNAL_STORAGE,
    )
    if (Build.VERSION.SDK_INT >= 33) wanted.add(Manifest.permission.POST_NOTIFICATIONS)
    // Android 10 et avant : écrire les morceaux reçus dans Musique/Music Player/Reçus.
    if (Build.VERSION.SDK_INT <= 29) wanted.add(Manifest.permission.WRITE_EXTERNAL_STORAGE)
    val missing = wanted.filter {
      ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
    }
    if (missing.isNotEmpty()) ActivityCompat.requestPermissions(this, missing.toTypedArray(), 1)
    contentResolver.registerContentObserver(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, true, mediaObserver)
    handleOpenIntent(intent)
    Updates.schedule(this)
    // Téléchargement sur téléphone : Python (yt-dlp) démarré à la première utilisation.
    YtDlpBridge.init(applicationContext)
    // Notifications instantanées choisies par la personne : le service repart à chaque ouverture.
    if (ProchesWatch.prefs(this).getBoolean("instant", false)) ProchesService.start(this)
  }

  override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    // Accès à la musique accordé après l'ouverture : la bibliothèque est relue. Un premier
    // scan lancé avant la réponse (ou pendant la boîte de dialogue) restait sinon vide.
    if (requestCode == 1 && grantResults.any { it == PackageManager.PERMISSION_GRANTED }) {
      main.removeCallbacks(notifyLibrary)
      main.postDelayed(notifyLibrary, 500)
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    handleOpenIntent(intent)
  }

  /** « Ouvrir avec Music Player » : fichier transmis à la page, qui le lit tout de suite. */
  private fun handleOpenIntent(intent: Intent?) {
    if (intent?.action != Intent.ACTION_VIEW) return
    val uri = intent.data ?: return
    val type = intent.type
    Thread {
      AudioFiles.resolve(this, uri, type)?.let { MediaCommands.openFile(it) }
    }.start()
  }

  /**
   * Téléphones (et écrans extérieurs des pliables : Z Flip, Z Fold fermé…) : portrait,
   * comme les lecteurs de musique courants. Tablettes et pliables ouverts (plus petit côté
   * d'au moins 600 dp) : rotation libre. Réévalué à chaque pliage ou dépliage.
   */
  private fun applyOrientation() {
    requestedOrientation =
      if (resources.configuration.smallestScreenWidthDp < 600) ActivityInfo.SCREEN_ORIENTATION_USER_PORTRAIT
      else ActivityInfo.SCREEN_ORIENTATION_FULL_USER
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    applyOrientation()
    pushSystemDark()
  }

  /** Mode sombre du téléphone, pour le mode « Comme le système » de la personnalisation. */
  private fun pushSystemDark() {
    val dark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    MediaCommands.webView?.post {
      MediaCommands.webView?.evaluateJavascript("window.__mpSystemDark && window.__mpSystemDark(" + dark + ")", null)
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    MediaCommands.webView = webView
    // Barres système, encoche et charnière : dimensions en px CSS transmises à la page,
    // sans consommer les marges (la page dessine sous les barres, edge-to-edge).
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
      )
      // Clavier : la vue web n'est pas redimensionnée (edge-to-edge), la page remonte d'elle-même
      // la zone de saisie au-dessus (--sa-ime).
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      val density = resources.displayMetrics.density
      MediaCommands.insets = JSONObject()
        .put("top", (bars.top / density).toDouble())
        .put("bottom", (bars.bottom / density).toDouble())
        .put("ime", (ime.bottom / density).toDouble())
        .put("left", (bars.left / density).toDouble())
        .put("right", (bars.right / density).toDouble())
        .toString()
      view.post {
        webView.evaluateJavascript("window.__mpInsets && window.__mpInsets(" + MediaCommands.insets + ")", null)
      }
      insets
    }
    webView.addJavascriptInterface(MediaBridge(applicationContext), "AndroidMedia")
    updates = UpdateBridge(this).also { webView.addJavascriptInterface(it, "AndroidUpdate") }
    webView.addJavascriptInterface(LookBridge(applicationContext), "AndroidLook")
    webView.addJavascriptInterface(ShareBridge(applicationContext), "AndroidShare")
    webView.addJavascriptInterface(DeleteBridge(this), "AndroidFiles")
    webView.addJavascriptInterface(AvisBridge(applicationContext), "AndroidAvis")
    webView.addJavascriptInterface(ProchesBridge(applicationContext), "AndroidProches")
    webView.addJavascriptInterface(LockScreenBridge(this), "AndroidLockScreen")
    // Retour : page précédente de l'interface ; à la racine, l'appli passe en arrière-plan
    // (comme la touche d'accueil) au lieu de se fermer et de couper la musique.
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        if (webView.canGoBack()) webView.goBack() else moveTaskToBack(true)
      }
    })
  }

  override fun onResume() {
    super.onResume()
    ProchesWatch.visible = true
    pushSystemDark()
    // Retour des réglages « installer des applis inconnues » : l'installation reprend.
    updates?.resumePending()
    try {
      val lock = multicast ?: (applicationContext.getSystemService(WIFI_SERVICE) as WifiManager)
        .createMulticastLock("music-player-partage")
        .also {
          it.setReferenceCounted(false)
          multicast = it
        }
      lock.acquire()
    } catch (e: Exception) {
      // pas de Wi-Fi : le partage à proximité attendra
    }
  }

  @Deprecated("Accord du système pour supprimer des fichiers (DeleteBridge)")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    @Suppress("DEPRECATION")
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode == DeleteBridge.REQUEST) DeleteBridge.done(resultCode == RESULT_OK)
  }

  override fun onPause() {
    ProchesWatch.visible = false
    multicast?.let { if (it.isHeld) it.release() }
    super.onPause()
  }

  override fun onDestroy() {
    contentResolver.unregisterContentObserver(mediaObserver)
    main.removeCallbacks(notifyLibrary)
    if (isFinishing) MediaCommands.webView = null
    super.onDestroy()
  }
}
`,
);

// 3. Pont JavaScript et service de lecture
fs.writeFileSync(
  path.join(kotlinDir, "MediaBridge.kt"),
  `package ${pkg}

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONObject

/** Commandes de la notification, de l'écran verrouillé ou d'un casque vers l'interface. */
object MediaCommands {
  @Volatile var webView: WebView? = null
  /** Dernières marges système connues (JSON, px CSS), relues par la page au démarrage. */
  @Volatile var insets: String = "{}"
  /** Fichier audio à ouvrir, en attente que la page le prenne (takeOpenedFile). */
  @Volatile var openedFile: String? = null

  fun openFile(path: String) {
    openedFile = path
    run("window.__mpOpenFile && window.__mpOpenFile()")
  }

  fun libraryChanged() = run("window.__mpLibraryChanged && window.__mpLibraryChanged()")

  private fun run(script: String) {
    val view = webView ?: return
    view.post { view.evaluateJavascript(script, null) }
  }

  fun send(command: String, arg: Long = 0) {
    val view = webView ?: return
    view.post {
      view.evaluateJavascript("window.__mpMedia && window.__mpMedia('$command', $arg)", null)
    }
  }
}

/** Appelé par la page (window.AndroidMedia) à chaque changement de morceau ou d'état. */
class MediaBridge(private val context: Context) {
  private var coverPath: String? = null
  private var cover: Bitmap? = null

  @JavascriptInterface
  fun update(json: String) {
    val o = JSONObject(json)
    val path = o.optString("cover", "")
    if (path != coverPath) {
      coverPath = path
      cover = if (path.isEmpty()) null else decode(path)
    }
    MediaService.show(
      context,
      NowPlayingInfo(
        title = o.optString("title"),
        artist = o.optString("artist"),
        album = o.optString("album"),
        durationMs = o.optLong("durationMs"),
        positionMs = o.optLong("positionMs"),
        playing = o.optBoolean("playing"),
        cover = cover,
      ),
    )
  }

  @JavascriptInterface
  fun clear() = MediaService.hide()

  /** Paroles du morceau en cours ({ lines: [[ms, texte]…], plain }), ou "" s'il n'y en a pas. */
  @JavascriptInterface
  fun lyrics(json: String) {
    if (json.isEmpty()) {
      MediaService.setLyrics(null)
      return
    }
    val o = JSONObject(json)
    val raw = o.optJSONArray("lines")
    val lines = mutableListOf<Pair<Long, String>>()
    if (raw != null) {
      for (i in 0 until raw.length()) {
        val line = raw.optJSONArray(i) ?: continue
        lines.add(line.optLong(0) to line.optString(1))
      }
    }
    MediaService.setLyrics(LyricsInfo(lines, o.optString("plain").takeIf { it.isNotBlank() }))
  }

  /** Marges des barres système, de l'encoche et de la charnière (JSON, px CSS). */
  @JavascriptInterface
  fun insets(): String = MediaCommands.insets

  /** Fichier audio reçu par « Ouvrir avec » (chemin), ou "" ; n'est remis qu'une fois. */
  @JavascriptInterface
  fun takeOpenedFile(): String {
    val path = MediaCommands.openedFile ?: return ""
    MediaCommands.openedFile = null
    return path
  }

  /** Garde l'écran allumé tant que les paroles défilent (vrai), ou rend la veille (faux). */
  @JavascriptInterface
  fun keepScreenOn(on: Boolean) {
    val view = MediaCommands.webView ?: return
    view.post { view.keepScreenOn = on }
  }

  /** Pochette réduite (~512 px) pour la notification et l'écran verrouillé. */
  private fun decode(path: String): Bitmap? =
    try {
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeFile(path, bounds)
      var sample = 1
      while (bounds.outWidth / (sample * 2) >= 512 && bounds.outHeight / (sample * 2) >= 512) sample *= 2
      BitmapFactory.decodeFile(path, BitmapFactory.Options().apply { inSampleSize = sample })
    } catch (e: Exception) {
      null
    }
}
`,
);

fs.writeFileSync(
  path.join(kotlinDir, "MediaService.kt"),
  `package ${pkg}

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.drawable.Icon
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log

/** Paroles : lignes (début en ms, déjà corrigé du décalage choisi, texte) ou texte seul. */
class LyricsInfo(val lines: List<Pair<Long, String>>, val plain: String?)

data class NowPlayingInfo(
  val title: String,
  val artist: String,
  val album: String,
  val durationMs: Long,
  val positionMs: Long,
  val playing: Boolean,
  val cover: Bitmap?,
)

/**
 * Service de lecture au premier plan : garde l'appli en vie écran éteint et affiche la
 * notification média (écran verrouillé, volet de notifications, montre, casque).
 */
class MediaService : Service() {
  companion object {
    private const val TAG = "MusicPlayerMedia"
    private const val CHANNEL = "playback"
    private const val NOTIFICATION_ID = 7
    private const val ACTION_PREVIOUS = "musicplayer.PREVIOUS"
    private const val ACTION_TOGGLE = "musicplayer.TOGGLE"
    private const val ACTION_NEXT = "musicplayer.NEXT"

    private val main = Handler(Looper.getMainLooper())
    private var instance: MediaService? = null
    private var info: NowPlayingInfo? = null
    /** Moment (horloge depuis le démarrage) où la position du morceau était juste. */
    private var infoAt = 0L
    private val listeners = mutableListOf<() -> Unit>()
    @Volatile private var lyricsInfo: LyricsInfo? = null

    /** Paroles du morceau en cours (lecteur de l'écran verrouillé), ou null. */
    fun lyrics(): LyricsInfo? = lyricsInfo

    fun setLyrics(next: LyricsInfo?) = main.post {
      lyricsInfo = next
      changed()
    }

    /** Morceau chargé et moment de sa position, ou null (lecteur de l'écran verrouillé). */
    fun current(): Pair<NowPlayingInfo, Long>? = info?.let { it to infoAt }

    fun addListener(listener: () -> Unit) = main.post { listeners.add(listener) }

    fun removeListener(listener: () -> Unit) = main.post { listeners.remove(listener) }

    private fun changed() = listeners.toList().forEach { it() }

    fun show(context: Context, next: NowPlayingInfo) {
      main.post {
        info = next
        infoAt = SystemClock.elapsedRealtime()
        changed()
        val service = instance
        if (service != null) {
          service.render()
        } else {
          try {
            context.startForegroundService(Intent(context, MediaService::class.java))
          } catch (e: Exception) {
            Log.w(TAG, "Service de lecture non démarré", e)
          }
        }
      }
    }

    fun hide() {
      main.post {
        info = null
        lyricsInfo = null
        changed()
        instance?.shutdown()
      }
    }
  }

  private lateinit var session: MediaSession
  private var wakeLock: PowerManager.WakeLock? = null

  /** Écran éteint : le lecteur de l'écran verrouillé est préparé (s'il est choisi). */
  private val screenOff = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = LockScreen.onScreenOff(context)
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    instance = this
    val channel = NotificationChannel(CHANNEL, "Lecture en cours", NotificationManager.IMPORTANCE_LOW)
    channel.setShowBadge(false)
    channel.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    getSystemService(NotificationManager::class.java).createNotificationChannel(channel)

    session = MediaSession(this, "MusicPlayer")
    session.setCallback(object : MediaSession.Callback() {
      override fun onPlay() = MediaCommands.send("play")
      override fun onPause() = MediaCommands.send("pause")
      override fun onStop() = MediaCommands.send("pause")
      override fun onSkipToNext() = MediaCommands.send("next")
      override fun onSkipToPrevious() = MediaCommands.send("previous")
      override fun onSeekTo(pos: Long) = MediaCommands.send("seek", pos)
    })
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      session.setSessionActivity(
        PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT),
      )
    }
    session.isActive = true
    registerReceiver(screenOff, IntentFilter(Intent.ACTION_SCREEN_OFF))
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_PREVIOUS -> MediaCommands.send("previous")
      ACTION_TOGGLE -> MediaCommands.send("toggle")
      ACTION_NEXT -> MediaCommands.send("next")
    }
    render()
    return START_NOT_STICKY
  }

  fun render() {
    val current = info ?: run {
      shutdown()
      return
    }
    session.setPlaybackState(
      PlaybackState.Builder()
        .setActions(
          PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
            PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS or
            PlaybackState.ACTION_SEEK_TO or PlaybackState.ACTION_STOP,
        )
        .setState(
          if (current.playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
          current.positionMs,
          if (current.playing) 1f else 0f,
          SystemClock.elapsedRealtime(),
        )
        .build(),
    )
    val meta = MediaMetadata.Builder()
      .putString(MediaMetadata.METADATA_KEY_TITLE, current.title)
      .putString(MediaMetadata.METADATA_KEY_ARTIST, current.artist)
      .putString(MediaMetadata.METADATA_KEY_ALBUM, current.album)
      .putLong(MediaMetadata.METADATA_KEY_DURATION, current.durationMs)
    current.cover?.let { meta.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, it) }
    session.setMetadata(meta.build())

    val smallIcon = resources.getIdentifier("ic_stat_music", "drawable", packageName)
      .takeIf { it != 0 } ?: android.R.drawable.ic_media_play
    val notification = Notification.Builder(this, CHANNEL)
      .setSmallIcon(smallIcon)
      .setContentTitle(current.title)
      .setContentText(current.artist)
      .setLargeIcon(current.cover)
      .setContentIntent(session.controller.sessionActivity)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setOngoing(current.playing)
      .setShowWhen(false)
      .setOnlyAlertOnce(true)
      .addAction(action(android.R.drawable.ic_media_previous, "Précédent", ACTION_PREVIOUS, 1))
      .addAction(
        if (current.playing) action(android.R.drawable.ic_media_pause, "Pause", ACTION_TOGGLE, 2)
        else action(android.R.drawable.ic_media_play, "Lecture", ACTION_TOGGLE, 2),
      )
      .addAction(action(android.R.drawable.ic_media_next, "Suivant", ACTION_NEXT, 3))
      .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0, 1, 2))
      .build()
    try {
      if (Build.VERSION.SDK_INT >= 29) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (e: Exception) {
      Log.w(TAG, "Premier plan refusé, simple notification", e)
      getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification)
    }
    holdWakeLock(current.playing)
  }

  private fun action(icon: Int, title: String, name: String, code: Int): Notification.Action {
    val intent = Intent(this, MediaService::class.java).setAction(name)
    val pending = PendingIntent.getService(this, code, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    return Notification.Action.Builder(Icon.createWithResource(this, icon), title, pending).build()
  }

  /** Garde le processeur éveillé pendant la lecture (enchaînement des morceaux écran éteint). */
  private fun holdWakeLock(on: Boolean) {
    val lock = wakeLock
      ?: (getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MusicPlayer:lecture")
        .also {
          it.setReferenceCounted(false)
          wakeLock = it
        }
    if (on) lock.acquire(6 * 60 * 60 * 1000L) else if (lock.isHeld) lock.release()
  }

  fun shutdown() {
    holdWakeLock(false)
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    // Appli balayée depuis les applications récentes : on ferme tout, musique comprise.
    shutdown()
    super.onTaskRemoved(rootIntent)
    android.os.Process.killProcess(android.os.Process.myPid())
  }

  override fun onDestroy() {
    holdWakeLock(false)
    try {
      unregisterReceiver(screenOff)
    } catch (e: Exception) {
    }
    session.release()
    if (instance === this) instance = null
    super.onDestroy()
  }
}
`,
);

fs.writeFileSync(
  path.join(kotlinDir, "UpdateBridge.kt"),
  `package ${pkg}

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.webkit.JavascriptInterface
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

class UpdateFileProvider : FileProvider()

data class Release(val version: String, val url: String, val size: Long, val sha256: String)

/**
 * Mises à jour : recherche de la dernière version sur GitHub (APK du processeur du
 * téléphone de préférence), téléchargement confié au service de téléchargement d'Android
 * (connexion lente, coupure, nouvel essai, appli fermée), installation, et notifications
 * « Mise à jour disponible » / « Prête à installer ».
 */
object Updates {
  private const val RELEASES = "https://api.github.com/repos/LoickAmg/Music-Player/releases?per_page=15"
  private const val PREFS = "music-player-updates"
  private const val CHANNEL = "updates"
  const val NOTIFY_AVAILABLE = 21
  private const val NOTIFY_READY = 22
  private const val JOB_ID = 4242
  private const val APK_NAME = "Music-Player-mise-a-jour.apk"

  /** Vrai pendant que la page suit le téléchargement (pas de notification « prête » en double). */
  @Volatile var watchedByPage = false

  fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun abi(): String =
    when (Build.SUPPORTED_ABIS.firstOrNull()) {
      "arm64-v8a" -> "arm64"
      "armeabi-v7a" -> "armv7"
      "x86_64" -> "x86_64"
      else -> "x86"
    }

  private fun versionKey(v: String): List<Int> =
    v.trimStart('v', 'V').split('.', '-').map { it.toIntOrNull() ?: -1 }.takeWhile { it >= 0 }

  private fun newer(a: List<Int>, b: List<Int>): Boolean {
    for (i in 0 until maxOf(a.size, b.size)) {
      val x = a.getOrElse(i) { 0 }
      val y = b.getOrElse(i) { 0 }
      if (x != y) return x > y
    }
    return false
  }

  fun installedVersion(context: Context): String =
    try {
      context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "0"
    } catch (e: Exception) {
      "0"
    }

  /** Version publiée plus récente que celle installée, ou null. */
  fun latest(context: Context): Release? {
    val connection = URL(RELEASES).openConnection() as HttpURLConnection
    connection.connectTimeout = 20000
    connection.readTimeout = 30000
    connection.setRequestProperty("User-Agent", "MusicPlayer")
    connection.setRequestProperty("Accept", "application/vnd.github+json")
    val releases = JSONArray(connection.inputStream.bufferedReader().use { it.readText() })
    var best: Release? = null
    var bestKey = versionKey(installedVersion(context))
    for (i in 0 until releases.length()) {
      val r = releases.getJSONObject(i)
      if (r.optBoolean("draft") || r.optBoolean("prerelease")) continue
      val version = r.optString("tag_name").removePrefix("app-v").removePrefix("v")
      val key = versionKey(version)
      if (!newer(key, bestKey)) continue
      val assets = r.optJSONArray("assets") ?: continue
      var own: JSONObject? = null
      var universal: JSONObject? = null
      var any: JSONObject? = null
      for (j in 0 until assets.length()) {
        val a = assets.getJSONObject(j)
        val name = a.optString("name")
        if (!name.endsWith(".apk")) continue
        if (name == "Music-Player-android-" + abi() + ".apk") own = a
        if (name == "Music-Player-android.apk") universal = a
        if (any == null) any = a
      }
      val chosen = own ?: universal ?: any ?: continue
      best = Release(version, chosen.optString("browser_download_url"), chosen.optLong("size"), digestOf(chosen))
      bestKey = key
    }
    return best
  }

  /** « sha256:9a42… » (champ digest de GitHub) → empreinte en minuscules, ou "" si absente. */
  fun digestOf(asset: JSONObject): String {
    val hex = asset.optString("digest").removePrefix("sha256:").lowercase()
    return if (hex.length == 64 && hex.all { it in '0'..'9' || it in 'a'..'f' }) hex else ""
  }

  /** Empreinte SHA-256 d'un fichier, en minuscules. */
  fun sha256Of(file: File): String {
    val md = java.security.MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
      val buffer = ByteArray(1 shl 16)
      while (true) {
        val n = input.read(buffer)
        if (n < 0) break
        md.update(buffer, 0, n)
      }
    }
    return md.digest().joinToString("") { "%02x".format(it) }
  }

  /** L'APK téléchargé est-il exactement celui publié ? Sinon il est effacé : un fichier abîmé
   *  ou modifié n'est jamais proposé à l'installation. Sans empreinte connue : accepté. */
  fun verifyApk(context: Context): Boolean {
    val expected = prefs(context).getString("download_sha256", null).orEmpty()
    if (expected.isEmpty()) return true
    val file = apkFile(context)
    val ok = file.exists() && try { sha256Of(file) == expected } catch (e: Exception) { false }
    if (!ok) file.delete()
    return ok
  }

  fun apkFile(context: Context): File =
    File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), APK_NAME)

  /** Lance le téléchargement de l'APK (ApkDownloader : parties en parallèle, reprise). */
  fun download(context: Context, url: String, version: String, sha256: String) =
    ApkDownloader.start(context, url, version, sha256)

  fun installIntent(context: Context): Intent =
    Intent(Intent.ACTION_VIEW)
      .setDataAndType(
        FileProvider.getUriForFile(context, context.packageName + ".updates", apkFile(context)),
        "application/vnd.android.package-archive",
      )
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)

  private fun ensureChannel(context: Context) {
    val channel = NotificationChannel(CHANNEL, "Mises à jour", NotificationManager.IMPORTANCE_DEFAULT)
    channel.description = "Nouvelle version de Music Player disponible ou prête à installer"
    context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
  }

  private fun smallIcon(context: Context): Int =
    context.resources.getIdentifier("ic_stat_music", "drawable", context.packageName)
      .takeIf { it != 0 } ?: android.R.drawable.stat_sys_download_done

  /** Notification « Mise à jour disponible », une seule fois par version. */
  fun notifyAvailable(context: Context, release: Release) {
    val prefs = prefs(context)
    if (prefs.getString("notified", null) == release.version) return
    prefs.edit()
      .putString("notified", release.version)
      .putString("pending_url", release.url)
      .putString("pending_version", release.version)
      .putString("pending_sha256", release.sha256)
      .apply()
    ensureChannel(context)
    val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      PendingIntent.getActivity(context, 1, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    val update = PendingIntent.getBroadcast(
      context,
      2,
      Intent(context, UpdateNowReceiver::class.java),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val megabytes = if (release.size > 0) " (" + (release.size / 1_000_000) + " Mo)" else ""
    val notification = Notification.Builder(context, CHANNEL)
      .setSmallIcon(smallIcon(context))
      .setContentTitle("Mise à jour disponible")
      .setContentText("Music Player " + release.version + " est prête à être installée" + megabytes + ".")
      .setContentIntent(open)
      .setAutoCancel(true)
      .addAction(
        Notification.Action.Builder(
          android.graphics.drawable.Icon.createWithResource(context, android.R.drawable.stat_sys_download),
          "Mettre à jour",
          update,
        ).build(),
      )
      .build()
    context.getSystemService(NotificationManager::class.java).notify(NOTIFY_AVAILABLE, notification)
  }

  /** Notification « Prête à installer » : un appui ouvre l'installation d'Android. */
  fun notifyReady(context: Context, version: String) {
    ensureChannel(context)
    val install = PendingIntent.getActivity(
      context,
      3,
      installIntent(context),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val notification = Notification.Builder(context, CHANNEL)
      .setSmallIcon(smallIcon(context))
      .setContentTitle("Mise à jour prête")
      .setContentText("Touchez pour installer Music Player " + version + ".")
      .setContentIntent(install)
      .setAutoCancel(true)
      .build()
    context.getSystemService(NotificationManager::class.java).notify(NOTIFY_READY, notification)
  }

  /** Vérification périodique (environ 3 fois par jour), même appli fermée ou après un redémarrage. */
  fun schedule(context: Context) {
    val scheduler = context.getSystemService(JobScheduler::class.java)
    if (scheduler.getPendingJob(JOB_ID) != null) return
    val job = JobInfo.Builder(JOB_ID, ComponentName(context, UpdateCheckJob::class.java))
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
      .setPeriodic(8 * 60 * 60 * 1000L)
      .setPersisted(true)
      .build()
    try {
      scheduler.schedule(job)
    } catch (e: Exception) {
      // planification refusée par le système : la vérification au lancement suffit
    }
  }
}

/** Vérification en arrière-plan. */
class UpdateCheckJob : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    Thread {
      try {
        Updates.latest(this)?.let { Updates.notifyAvailable(this, it) }
      } catch (e: Exception) {
        // hors ligne : prochaine vérification plus tard
      }
      jobFinished(params, false)
    }.start()
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean = true
}

/** Bouton « Mettre à jour » de la notification : téléchargement de la version annoncée. */
class UpdateNowReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val prefs = Updates.prefs(context)
    val url = prefs.getString("pending_url", null) ?: return
    try {
      Updates.download(context, url, prefs.getString("pending_version", null) ?: "", prefs.getString("pending_sha256", null) ?: "")
    } catch (e: Exception) {
      // Adresse refusée ou service de téléchargement indisponible : la notification reste.
    }
  }
}

/** Ancien téléchargement par le gestionnaire d'Android (avant 0.15.0) : plus utilisé, gardé
 *  pour que le manifeste reste valable. La fin du téléchargement est suivie par ApkDownloader. */
class UpdateDownloadedReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {}
}

/**
 * Téléchargement de l'APK de mise à jour (0.15.0), à la place du gestionnaire de
 * téléchargement d'Android : celui-ci ne prenait qu'un flux, souvent très lent (≈50 ko/s sur une
 * connexion où le même fichier arrive à 1,8 Mo/s), et chaque nouvel essai repartait de zéro.
 * Ici : jusqu'à 4 parties téléchargées en même temps (le serveur de GitHub accepte les plages),
 * chaque partie reprend là où elle s'est arrêtée après une coupure (adresse signée de GitHub
 * redemandée si elle a expiré), taille puis empreinte SHA-256 vérifiées, un seul nouvel essai
 * complet si le fichier est abîmé. Notification d'avancement (service au premier plan, écran
 * éteint compris). Avancement lu par la page (UpdateBridge) ou, appli fermée, notification
 * « Prête à installer » à la fin.
 */
object ApkDownloader {
  @Volatile var phase = "idle" // idle, running, verifying, done, failed
  @Volatile var done = 0L
  @Volatile var total = 0L
  @Volatile var speed = 0.0 // octets par seconde (moyenne glissante)
  @Volatile var message = ""
  @Volatile var version = ""
  private var url = ""
  private var thread: Thread? = null

  private const val PREFIX = "https://github.com/LoickAmg/Music-Player/releases/download/"
  private const val PARTS = 4
  private const val TRIES = 8

  @Synchronized
  fun start(context: Context, url: String, version: String, sha256: String) {
    // Adresses du projet seulement : la page ne peut pas faire télécharger un autre fichier.
    require(url.startsWith(PREFIX)) { "adresse de mise à jour refusée." }
    if (thread?.isAlive == true && this.url == url) return
    this.url = url
    this.version = version
    phase = "running"
    done = 0
    total = 0
    speed = 0.0
    message = ""
    Updates.prefs(context).edit().putString("download_version", version)
      .putString("download_url", url).putString("download_sha256", sha256.lowercase()).apply()
    context.getSystemService(NotificationManager::class.java).cancel(Updates.NOTIFY_AVAILABLE)
    val app = context.applicationContext
    thread = Thread { run(app, url, version) }.also { it.start() }
  }

  private fun open(address: String, from: Long, to: Long): HttpURLConnection =
    (URL(address).openConnection() as HttpURLConnection).apply {
      connectTimeout = 15_000
      readTimeout = 20_000
      instanceFollowRedirects = true
      setRequestProperty("User-Agent", "MusicPlayer-Android")
      if (to >= from) setRequestProperty("Range", "bytes=" + from + "-" + to)
    }

  /** Adresse finale (après redirection), taille, plages acceptées. */
  private fun resolve(address: String): Triple<String, Long, Boolean> {
    val c = open(address, 0, 0)
    try {
      val code = c.responseCode
      val final = c.url.toString()
      if (code == 206) {
        val size = c.getHeaderField("Content-Range")?.substringAfterLast('/')?.toLongOrNull() ?: -1L
        if (size > 0) return Triple(final, size, true)
      }
      if (code in 200..299) return Triple(final, c.contentLengthLong, false)
      throw java.io.IOException("réponse " + code + " du serveur de GitHub")
    } finally {
      c.disconnect()
    }
  }

  private fun run(context: Context, start: String, version: String) {
    val title = "Mise à jour " + version
    TransferService.show(context, "Préparation du téléchargement…", -1, title)
    try {
      for (round in 1..2) {
        if (round == 2) message = "Fichier abîmé pendant le téléchargement : nouvel essai complet…"
        fetch(context, start, title)
        phase = "verifying"
        message = "Vérification du fichier…"
        TransferService.show(context, message, 100, title)
        if (Updates.verifyApk(context)) {
          message = ""
          phase = "done"
          if (!Updates.watchedByPage) Updates.notifyReady(context, version)
          return
        }
        phase = "running"
      }
      throw java.io.IOException("le fichier reçu ne correspond pas à la version publiée (abîmé deux fois). Réessaie plus tard ou sur un autre réseau.")
    } catch (e: Exception) {
      message = e.message ?: e.toString()
      phase = "failed"
    } finally {
      TransferService.hide()
    }
  }

  /** Télécharge l'APK entier dans apkFile, par parties, avec reprise. */
  private fun fetch(context: Context, start: String, title: String) {
    val file = Updates.apkFile(context)
    file.parentFile?.mkdirs()
    file.delete()
    var resolved: Triple<String, Long, Boolean>? = null
    var lastError: Exception? = null
    for (attempt in 0 until TRIES) {
      try {
        resolved = resolve(start)
        break
      } catch (e: Exception) {
        lastError = e
        message = "Connexion au serveur… nouvel essai (" + (attempt + 1) + "/" + TRIES + ")"
        Thread.sleep(minOf(2_000L shl attempt, 30_000L))
      }
    }
    val (firstAddress, size, ranges) = resolved ?: throw java.io.IOException("serveur injoignable : " + (lastError?.message ?: "connexion impossible"))
    total = size
    val address = java.util.concurrent.atomic.AtomicReference(firstAddress)
    val parts = if (ranges && size > 4_000_000) PARTS else 1
    if (size > 0) java.io.RandomAccessFile(file, "rw").use { it.setLength(size) }
    val chunk = if (size > 0) (size + parts - 1) / parts else 0
    val progress = java.util.concurrent.atomic.AtomicLongArray(parts)
    val failures = arrayOfNulls<Exception>(parts)
    val workers = (0 until parts).map { index ->
      Thread {
        val from = index * chunk
        val to = if (size > 0) minOf(size, from + chunk) - 1 else -1L
        var tries = 0
        while (true) {
          val position = from + progress.get(index)
          if (size > 0 && position > to) break
          try {
            val c = open(address.get(), if (ranges) position else 0, if (ranges) to else -1)
            try {
              val code = c.responseCode
              if (code == 403 || code == 410) {
                // Adresse signée de GitHub expirée : on en redemande une.
                address.set(resolve(start).first)
                throw java.io.IOException("adresse expirée")
              }
              if (code !in 200..299) throw java.io.IOException("réponse " + code)
              if (!ranges) progress.set(index, 0)
              java.io.RandomAccessFile(file, "rw").use { out ->
                out.seek(if (ranges) position else 0)
                c.inputStream.use { input ->
                  val buffer = ByteArray(1 shl 16)
                  while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    out.write(buffer, 0, n)
                    progress.addAndGet(index, n.toLong())
                  }
                }
              }
              if (size <= 0 || from + progress.get(index) > to) break
              throw java.io.IOException("connexion fermée trop tôt")
            } finally {
              c.disconnect()
            }
          } catch (e: Exception) {
            if (++tries > TRIES) {
              failures[index] = e
              break
            }
            message = "Connexion lente ou coupée : reprise automatique là où elle s'était arrêtée…"
            Thread.sleep(minOf(1_000L shl tries, 20_000L))
          }
        }
      }.also { it.start() }
    }
    // Avancement : octets reçus, vitesse lissée, notification.
    var lastBytes = 0L
    var lastAt = SystemClock.elapsedRealtime()
    while (workers.any { it.isAlive }) {
      Thread.sleep(500)
      val received = (0 until parts).sumOf { progress.get(it) }
      val now = SystemClock.elapsedRealtime()
      val instant = (received - lastBytes) * 1000.0 / (now - lastAt).coerceAtLeast(1)
      speed = if (speed == 0.0) instant else speed * 0.7 + instant * 0.3
      lastBytes = received
      lastAt = now
      done = received
      if (instant > 0 && message.startsWith("Connexion")) message = ""
      val percent = if (size > 0) (received * 100 / size).toInt() else -1
      TransferService.show(context, detail(), percent, title)
    }
    done = (0 until parts).sumOf { progress.get(it) }
    failures.firstOrNull { it != null }?.let { throw java.io.IOException("connexion interrompue trop souvent (" + it.message + ").") }
    if (size > 0 && file.length() != size) throw java.io.IOException("fichier incomplet.")
  }

  /** « 45 % · 2,1 Mo/s · 25 s restantes » */
  fun detail(): String {
    val parts = mutableListOf<String>()
    if (total > 0) parts.add((done * 100 / total).toString() + " %")
    if (speed > 0) {
      parts.add(if (speed >= 1_000_000) String.format(java.util.Locale.FRANCE, "%.1f Mo/s", speed / 1_000_000) else (speed / 1000).toInt().toString() + " ko/s")
      if (total > done) {
        val left = ((total - done) / speed).toLong()
        if (left > 0) parts.add(if (left >= 60) (left / 60).toString() + " min " + (left % 60) + " s restantes" else left.toString() + " s restantes")
      }
    }
    return parts.joinToString(" · ")
  }
}

/**
 * Mise à jour depuis l'appli (window.AndroidUpdate) : téléchargement (ApkDownloader), puis
 * installation. Avancement renvoyé à la page par window.__mpUpdate(étape, valeur) :
 * « progress » (0 à 1, ou -1), « detail » (vitesse, temps restant), « waiting » (message),
 * « permission », « ready », « error ».
 */
class UpdateBridge(private val activity: Activity) {
  @Volatile private var installPending = false

  @JavascriptInterface
  fun download(url: String, version: String, sha256: String) {
    try {
      Updates.download(activity, url, version, sha256)
    } catch (e: Exception) {
      report("error", JSONObject.quote(e.message ?: e.toString()))
      return
    }
    Updates.watchedByPage = true
    Thread { watch() }.start()
  }

  /** Avancement transmis à la page jusqu'à la fin, puis installation. */
  private fun watch() {
    while (true) {
      when (ApkDownloader.phase) {
        "done" -> {
          Updates.watchedByPage = false
          report("progress", "1")
          activity.runOnUiThread { launchInstaller() }
          return
        }
        "failed" -> {
          Updates.watchedByPage = false
          report("error", JSONObject.quote(ApkDownloader.message))
          return
        }
        else -> {
          val total = ApkDownloader.total
          report("progress", if (total > 0) (ApkDownloader.done.toDouble() / total).toString() else "-1")
          report("detail", JSONObject.quote(ApkDownloader.detail()))
          val message = ApkDownloader.message
          if (message.isNotEmpty()) report("waiting", JSONObject.quote(message))
        }
      }
      Thread.sleep(500)
    }
  }

  /** Après le passage par les réglages d'Android : l'installation reprend si autorisée. */
  fun resumePending() {
    if (!installPending) return
    if (Build.VERSION.SDK_INT < 26 || activity.packageManager.canRequestPackageInstalls()) {
      installPending = false
      launchInstaller()
    }
  }

  private fun launchInstaller() {
    if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
      installPending = true
      report("permission", "0")
      activity.startActivity(
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.packageName)),
      )
      return
    }
    try {
      activity.startActivity(Updates.installIntent(activity))
      report("ready", "1")
    } catch (e: Exception) {
      report("error", JSONObject.quote(e.message ?: e.toString()))
    }
  }

  /** Secours : la page de téléchargement du projet dans le navigateur (adresses du projet seulement). */
  @JavascriptInterface
  fun openInBrowser(url: String) {
    if (!url.startsWith("https://github.com/LoickAmg/Music-Player/")) return
    activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }

  /** Faux si l'économiseur de batterie peut empêcher la vérification en arrière-plan. */
  @JavascriptInterface
  fun backgroundAllowed(): Boolean =
    activity.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(activity.packageName)

  @JavascriptInterface
  fun openBatterySettings() {
    try {
      activity.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
    } catch (e: Exception) {
      activity.startActivity(Intent(Settings.ACTION_SETTINGS))
    }
  }

  private fun report(stage: String, value: String) {
    val view = MediaCommands.webView ?: return
    view.post {
      view.evaluateJavascript("window.__mpUpdate && window.__mpUpdate('" + stage + "', " + value + ")", null)
    }
  }
}
`,
);

fs.writeFileSync(
  path.join(kotlinDir, "AudioFiles.kt"),
  `package ${pkg}

import android.content.Context
import android.net.Uri
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import java.io.File

/** Chemin lisible d'un fichier audio reçu par « Ouvrir avec ». */
object AudioFiles {
  fun resolve(context: Context, uri: Uri, type: String?): String? {
    if (uri.scheme == "file") return uri.path
    // Chemin réel quand le fournisseur le connaît (musique, téléchargements…).
    try {
      context.contentResolver.query(uri, arrayOf(MediaStore.MediaColumns.DATA), null, null, null)?.use { c ->
        val i = c.getColumnIndex(MediaStore.MediaColumns.DATA)
        if (i >= 0 && c.moveToFirst()) {
          val p = c.getString(i)
          if (p != null && File(p).canRead()) return p
        }
      }
    } catch (e: Exception) {
      // fournisseur sans chemin (messagerie, nuage…) : copie ci-dessous
    }
    // Sinon copie dans l'espace de l'appli (WhatsApp, Drive…).
    return try {
      var name = displayName(context, uri) ?: "morceau"
      name = name.filter { it.isLetterOrDigit() || it in " ._-()[]&,!'" }.ifBlank { "morceau" }
      if (!name.contains('.')) {
        val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(type ?: context.contentResolver.getType(uri))
        if (ext != null) name = name + "." + ext
      }
      val dir = File(context.filesDir, "ouverts").apply { mkdirs() }
      val out = File(dir, name)
      val input = context.contentResolver.openInputStream(uri) ?: return null
      input.use { src -> out.outputStream().use { src.copyTo(it) } }
      out.absolutePath
    } catch (e: Exception) {
      null
    }
  }

  private fun displayName(context: Context, uri: Uri): String? =
    try {
      context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
        if (c.moveToFirst()) c.getString(0) else null
      }
    } catch (e: Exception) {
      null
    }
}
`,
);

// 3 ter. Partage (export .mpshare) : feuille de partage du système (WhatsApp, Bluetooth,
// e-mail, Drive…) sur un fichier déjà préparé par l'appli dans son dossier « partages/ ».
fs.writeFileSync(
  path.join(kotlinDir, "ShareBridge.kt"),
  `package ${pkg}

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import java.io.File

class ShareFileProvider : FileProvider()

/** Service de premier plan pendant un partage (envoi ou réception) : notification avec
 *  l'avancement, processeur et Wi-Fi gardés éveillés. Sans lui, Android suspend l'appli peu
 *  après le passage en arrière-plan et le transfert (threads Rust) s'arrête. */
class TransferService : Service() {
  companion object {
    private const val CHANNEL = "partages"
    private const val NOTIFICATION_ID = 7302
    @Volatile var instance: TransferService? = null

    fun show(context: Context, text: String, percent: Int, title: String = "Partage en cours") {
      val running = instance
      if (running != null) {
        running.update(text, percent, title)
        return
      }
      val intent = Intent(context, TransferService::class.java)
        .putExtra("text", text)
        .putExtra("percent", percent)
        .putExtra("title", title)
      try {
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
      } catch (e: Exception) {
        // Démarrage refusé (appli déjà en arrière-plan) : le transfert continue tant
        // qu'Android laisse l'appli en vie.
      }
    }

    fun hide() {
      instance?.finish()
    }
  }

  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    instance = this
    val notification = build(
      intent?.getStringExtra("text") ?: "Partage en cours",
      intent?.getIntExtra("percent", -1) ?: -1,
      intent?.getStringExtra("title") ?: "Partage en cours",
    )
    try {
      if (Build.VERSION.SDK_INT >= 29) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (e: Exception) {
      getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification)
    }
    hold()
    return START_NOT_STICKY
  }

  fun update(text: String, percent: Int, title: String = "Partage en cours") {
    getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, build(text, percent, title))
  }

  private fun build(text: String, percent: Int, title: String): Notification {
    val manager = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL) == null) {
      manager.createNotificationChannel(NotificationChannel(CHANNEL, "Partages", NotificationManager.IMPORTANCE_LOW))
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
    return builder
      .setSmallIcon(if (title.startsWith("Mise à jour") || title.startsWith("Recherche")) android.R.drawable.stat_sys_download else android.R.drawable.stat_sys_upload)
      .setContentTitle(title)
      .setContentText(text.take(200))
      .setContentIntent(open)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setShowWhen(false)
      .setProgress(100, percent.coerceIn(0, 100), percent < 0)
      .build()
  }

  private fun hold() {
    if (wakeLock == null) {
      wakeLock = (getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MusicPlayer:partage")
        .also { it.setReferenceCounted(false); it.acquire(6 * 60 * 60 * 1000L) }
    }
    if (wifiLock == null) {
      @Suppress("DEPRECATION")
      wifiLock = (applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
        .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "MusicPlayer:partage")
        .also { it.setReferenceCounted(false); it.acquire() }
    }
  }

  fun finish() {
    wakeLock?.let { if (it.isHeld) it.release() }
    wifiLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
    wifiLock = null
    instance = null
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    if (instance === this) instance = null
    wakeLock?.let { if (it.isHeld) it.release() }
    wifiLock?.let { if (it.isHeld) it.release() }
    super.onDestroy()
  }
}

/** Partage un fichier déjà exporté par l'appli (archive .mpshare) via la feuille de partage
 *  du système. Appelé depuis la page (window.AndroidShare) juste après un export réussi. */
class ShareBridge(private val context: Context) {
  @JavascriptInterface
  fun share(path: String): Boolean {
    return try {
      val file = File(path).canonicalFile
      // Seule une archive préparée par l'appli dans son cache est acceptée (commands.rs,
      // share_temp_dir : cache de Tauri = cacheDir), jamais un chemin arbitraire de la page.
      val base = context.cacheDir.canonicalFile
      if (!file.isFile || !file.path.startsWith(base.path + File.separator)) return false
      val uri = FileProvider.getUriForFile(context, context.packageName + ".shares", file)
      val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension) ?: "application/octet-stream"
      val send = Intent(Intent.ACTION_SEND).apply {
        type = mime
        putExtra(Intent.EXTRA_STREAM, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      true
    } catch (e: Exception) {
      false
    }
  }

  /** Notification « partage en cours » (percent : 0 à 100, -1 si inconnu). */
  @JavascriptInterface
  fun transferNotice(text: String, percent: Int) {
    TransferService.show(context, text, percent)
  }

  /** Même notification pour toute tâche longue (recherche de pochettes…), avec son titre :
   *  tant qu'elle est là, Android ne fige pas l'appli quand on la quitte. */
  @JavascriptInterface
  fun taskNotice(title: String, text: String, percent: Int) {
    TransferService.show(context, text, percent, title.take(60))
  }

  @JavascriptInterface
  fun transferDone() {
    TransferService.hide()
  }

  /** Texte à partager (code de partage à distance, à envoyer par messagerie). */
  @JavascriptInterface
  fun shareText(text: String): Boolean {
    return try {
      val send = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, text.take(2000))
      }
      context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      true
    } catch (e: Exception) {
      false
    }
  }
}
`,
);

// 3 quater. Suppression de fichiers audio (doublons) : Android ne laisse pas une appli
// effacer la musique d'une autre sans l'accord de la personne, demandé par le système.
fs.writeFileSync(
  path.join(kotlinDir, "DeleteBridge.kt"),
  `package ${pkg}

import android.Manifest
import android.app.Activity
import android.app.RecoverableSecurityException
import android.content.ContentUris
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.webkit.JavascriptInterface
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import java.io.File

/** window.AndroidFiles.deleteFiles(chemins JSON) : vrai si une demande est en cours, dont la
 *  réponse revient par window.__mpDeleted(accord). Seuls des fichiers audio connus de
 *  MediaStore (la musique du téléphone) peuvent être visés. */
class DeleteBridge(private val activity: Activity) {
  companion object {
    const val REQUEST = 4207

    fun done(ok: Boolean) {
      MediaCommands.webView?.post {
        MediaCommands.webView?.evaluateJavascript("window.__mpDeleted && window.__mpDeleted(" + ok + ")", null)
      }
    }
  }

  @JavascriptInterface
  fun deleteFiles(json: String): Boolean {
    return try {
      val paths = JSONArray(json).let { a -> (0 until a.length()).map { a.getString(it) } }
      val targets = paths.mapNotNull { p -> uriFor(p)?.let { p to it } }
      val uris = targets.map { it.second }
      if (uris.isEmpty()) return false
      when {
        Build.VERSION.SDK_INT >= 30 -> {
          val request = MediaStore.createDeleteRequest(activity.contentResolver, uris)
          activity.runOnUiThread {
            activity.startIntentSenderForResult(request.intentSender, REQUEST, null, 0, 0, 0)
          }
          true
        }
        Build.VERSION.SDK_INT == 29 -> {
          // Android 10 : accord demandé fichier par fichier ; la page relance pour la suite.
          for (uri in uris) {
            try {
              activity.contentResolver.delete(uri, null, null)
            } catch (e: RecoverableSecurityException) {
              activity.runOnUiThread {
                activity.startIntentSenderForResult(e.userAction.actionIntent.intentSender, REQUEST, null, 0, 0, 0)
              }
              return true
            }
          }
          done(true)
          true
        }
        else -> {
          val permission = Manifest.permission.WRITE_EXTERNAL_STORAGE
          if (ContextCompat.checkSelfPermission(activity, permission) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(activity, arrayOf(permission), 2)
            return false
          }
          var ok = true
          for ((path, uri) in targets) {
            val file = File(path)
            if (!(file.exists() && file.delete()) && activity.contentResolver.delete(uri, null, null) == 0) ok = false
          }
          done(ok)
          true
        }
      }
    } catch (e: Exception) {
      false
    }
  }

  /** Réglages « Applis par défaut » du téléphone (sinon la fiche de l'appli). */
  @JavascriptInterface
  fun openDefaultApps(): Boolean {
    for (action in listOf(android.provider.Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS, android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS)) {
      try {
        val intent = android.content.Intent(action).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        if (action == android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS) {
          intent.data = Uri.fromParts("package", activity.packageName, null)
        }
        activity.startActivity(intent)
        return true
      } catch (e: Exception) {
        // réglage absent sur ce téléphone : suivant
      }
    }
    return false
  }

  private fun uriFor(path: String): Uri? {
    val collection = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
    @Suppress("DEPRECATION")
    activity.contentResolver.query(
      collection,
      arrayOf(MediaStore.Audio.Media._ID),
      MediaStore.Audio.Media.DATA + "=?",
      arrayOf(path),
      null,
    )?.use { cursor ->
      if (cursor.moveToFirst()) return ContentUris.withAppendedId(collection, cursor.getLong(0))
    }
    return null
  }
}
`,
);

// 3 quinquies. Avis reçus (administrateur) : vérification en arrière-plan toutes les heures
// environ, notification d'un nouvel avis même appli fermée (même modèle que UpdateCheckJob).
fs.writeFileSync(
  path.join(kotlinDir, "AvisWatch.kt"),
  `package ${pkg}

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.webkit.JavascriptInterface
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

object AvisWatch {
  private const val PREFS = "music-player-avis"
  private const val CHANNEL = "avis"
  private const val JOB_ID = 4243
  private const val NOTIFY = 31

  fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun watch(context: Context, base: String, code: String, notified: Long) {
    prefs(context).edit().putString("base", base).putString("code", code).putLong("notified", notified).apply()
    val scheduler = context.getSystemService(JobScheduler::class.java)
    if (scheduler.getPendingJob(JOB_ID) != null) return
    val job = JobInfo.Builder(JOB_ID, ComponentName(context, AvisCheckJob::class.java))
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
      .setPeriodic(60 * 60 * 1000L)
      .setPersisted(true)
      .build()
    try {
      scheduler.schedule(job)
    } catch (e: Exception) {
      // planification refusée : la vérification appli ouverte suffit
    }
  }

  fun stop(context: Context) {
    Push.unregister(context)
    prefs(context).edit().clear().apply()
    context.getSystemService(JobScheduler::class.java).cancel(JOB_ID)
  }

  /** Nouveaux avis depuis la dernière notification : notification du système. */
  fun check(context: Context) {
    val prefs = prefs(context)
    val base = prefs.getString("base", null) ?: return
    val code = prefs.getString("code", null) ?: return
    val connection = URL(base + "/v1/avis/nouveaux").openConnection() as HttpURLConnection
    connection.requestMethod = "POST"
    connection.doOutput = true
    connection.connectTimeout = 15000
    connection.readTimeout = 15000
    connection.outputStream.use { it.write(JSONObject().put("admin", code).toString().toByteArray()) }
    if (connection.responseCode != 200) return
    val body = JSONObject(connection.inputStream.bufferedReader().readText())
    val count = body.optInt("nouveaux", 0)
    val last = body.optJSONObject("dernier") ?: return
    val at = last.optLong("at", 0L)
    if (at <= prefs.getLong("notified", 0L)) return
    prefs.edit().putLong("notified", at).apply()
    val manager = context.getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL) == null) {
      manager.createNotificationChannel(NotificationChannel(CHANNEL, "Avis reçus", NotificationManager.IMPORTANCE_DEFAULT))
    }
    val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      PendingIntent.getActivity(context, 5, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    val message = last.optString("message").let { if (it.length > 90) it.take(90) + "…" else it }
    val notification = Notification.Builder(context, CHANNEL)
      .setSmallIcon(android.R.drawable.ic_dialog_email)
      .setContentTitle(if (count > 1) "$count nouveaux avis sur Music Player" else "Nouvel avis sur Music Player")
      .setContentText(message)
      .setStyle(Notification.BigTextStyle().bigText(message))
      .setContentIntent(open)
      .setAutoCancel(true)
      .build()
    manager.notify(NOTIFY, notification)
  }
}

class AvisCheckJob : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    Thread {
      try {
        AvisWatch.check(this)
      } catch (e: Exception) {
        // hors ligne : prochaine vérification plus tard
      }
      jobFinished(params, false)
    }.start()
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean = true
}

/** window.AndroidAvis : la page transmet l'accès administrateur (et la dernière notification). */
class AvisBridge(private val context: Context) {
  @JavascriptInterface
  fun watch(base: String, code: String, notified: Double) {
    AvisWatch.watch(context, base, code, notified.toLong())
  }

  @JavascriptInterface
  fun stop() {
    AvisWatch.stop(context)
  }
}
`,
);

// 3 quinquies. Proches : messages et demandes signalés appli fermée (tâche de fond).
fs.writeFileSync(
  path.join(kotlinDir, "ProchesWatch.kt"),
  `package ${pkg}

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.webkit.JavascriptInterface
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

object ProchesWatch {
  /** Appli à l'écran : la page prévient elle-même (pas de notification en double). */
  @Volatile var visible = false
  private const val PREFS = "music-player-proches"
  private const val CHANNEL = "proches"
  private const val JOB_ID = 4244
  private const val NOTIFY = 32

  fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun watch(context: Context, base: String, code: String, secret: String, since: Long, names: String) {
    val known = prefs(context).getLong("since", 0L)
    prefs(context).edit().putString("base", base).putString("code", code).putString("secret", secret).putLong("since", maxOf(known, since)).putString("names", names).apply()
    Push.register(context)
    val scheduler = context.getSystemService(JobScheduler::class.java)
    if (scheduler.getPendingJob(JOB_ID) != null) return
    val job = JobInfo.Builder(JOB_ID, ComponentName(context, ProchesCheckJob::class.java))
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
      .setPeriodic(15 * 60 * 1000L)
      .setPersisted(true)
      .build()
    try {
      scheduler.schedule(job)
    } catch (e: Exception) {
      // planification refusée : les messages arrivent à la prochaine ouverture
    }
  }

  fun stop(context: Context) {
    prefs(context).edit().clear().apply()
    context.getSystemService(JobScheduler::class.java).cancel(JOB_ID)
    ProchesService.stop(context)
  }

  /** Nouveautés du journal du profil depuis la dernière fois : une notification. */
  fun check(context: Context) {
    if (visible) return
    val prefs = prefs(context)
    val base = prefs.getString("base", null) ?: return
    val code = prefs.getString("code", null) ?: return
    val secret = prefs.getString("secret", null) ?: return
    val since = prefs.getLong("since", 0L)
    val connection = URL(base + "/v1/profil/" + code + "/journal").openConnection() as HttpURLConnection
    connection.requestMethod = "POST"
    connection.doOutput = true
    connection.connectTimeout = 15000
    connection.readTimeout = 15000
    connection.outputStream.use { it.write(JSONObject().put("secret", secret).put("depuis", since + 1).toString().toByteArray()) }
    if (connection.responseCode != 200) return
    val entries = JSONObject(connection.inputStream.bufferedReader().readText()).optJSONArray("entrees") ?: return
    val names = try { JSONObject(prefs.getString("names", "{}") ?: "{}") } catch (e: Exception) { JSONObject() }
    var latest = since
    var words = 0
    var requests = 0
    var who = ""
    for (i in 0 until entries.length()) {
      val e = entries.getJSONObject(i)
      latest = maxOf(latest, e.optLong("at", 0L))
      if (e.optBoolean("moi", false)) continue
      val type = e.optString("type")
      if (type == "mot") words++ else if (type == "demande") requests++ else continue
      val from = e.optString("de")
      who = names.optString(from).ifBlank { e.optString("nom") }
    }
    prefs.edit().putLong("since", latest).apply()
    if (words + requests == 0) return
    val manager = context.getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL) == null) {
      manager.createNotificationChannel(NotificationChannel(CHANNEL, "Messages et demandes des proches", NotificationManager.IMPORTANCE_DEFAULT))
    }
    val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      PendingIntent.getActivity(context, 6, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    val title = when {
      words > 1 -> "" + words + " nouveaux messages"
      words == 1 -> if (who.isBlank()) "Nouveau message" else "Message de " + who
      requests > 1 -> "" + requests + " demandes d'ajout"
      else -> if (who.isBlank()) "Demande d'ajout" else who + " veut vous ajouter"
    }
    val notification = Notification.Builder(context, CHANNEL)
      .setSmallIcon(android.R.drawable.ic_dialog_email)
      .setContentTitle(title)
      .setContentText("Music Player · Proches")
      .setContentIntent(open)
      .setAutoCancel(true)
      .build()
    manager.notify(NOTIFY, notification)
  }
}

class ProchesCheckJob : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    Thread {
      try {
        ProchesWatch.check(this)
      } catch (e: Exception) {
        // hors ligne : prochaine vérification plus tard
      }
      jobFinished(params, false)
    }.start()
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean = true
}

/**
 * Notifications instantanées (option des Réglages) : un service discret qui reste actif et lit le
 * journal du profil chaque minute, appli fermée. Sans les services Google (Huawei…), c'est le seul
 * moyen fiable : la tâche planifiée d'Android peut attendre des heures. Une notification
 * permanente, la plus discrète possible, le signale (Android l'exige).
 */
class ProchesService : Service() {
  companion object {
    private const val CHANNEL = "joignable"
    private const val NOTIFICATION_ID = 7303
    private const val EVERY = 60_000L

    fun start(context: Context) {
      val intent = Intent(context, ProchesService::class.java)
      try {
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
      } catch (e: Exception) {
        // démarrage refusé (appli en arrière-plan) : il repartira à la prochaine ouverture
      }
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, ProchesService::class.java))
    }
  }

  private val handler = Handler(Looper.getMainLooper())
  private val tick = object : Runnable {
    override fun run() {
      Thread {
        try {
          ProchesWatch.check(this@ProchesService)
        } catch (e: Exception) {
          // hors ligne : au prochain tour
        }
      }.start()
      handler.postDelayed(this, EVERY)
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val manager = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL) == null) {
      manager.createNotificationChannel(NotificationChannel(CHANNEL, "Rester joignable", NotificationManager.IMPORTANCE_MIN))
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 8, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
    val notification = builder
      .setSmallIcon(android.R.drawable.ic_dialog_email)
      .setContentTitle("Music Player reste joignable")
      .setContentText("Messages et sons de vos proches, même appli fermée")
      .setContentIntent(open)
      .setOngoing(true)
      .setShowWhen(false)
      .build()
    try {
      if (Build.VERSION.SDK_INT >= 34) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (e: Exception) {
      stopSelf()
      return START_NOT_STICKY
    }
    handler.removeCallbacks(tick)
    handler.post(tick)
    return START_STICKY
  }

  override fun onDestroy() {
    handler.removeCallbacks(tick)
    super.onDestroy()
  }
}

/** window.AndroidProches : la page transmet le profil et où elle en est du journal. */
class ProchesBridge(private val context: Context) {
  /** Notifications instantanées : marche ou arrêt du service, retenu pour les prochains lancements. */
  @JavascriptInterface
  fun instant(on: Boolean) {
    ProchesWatch.prefs(context).edit().putBoolean("instant", on).apply()
    if (on) ProchesService.start(context) else ProchesService.stop(context)
  }

  @JavascriptInterface
  fun watch(base: String, code: String, secret: String, since: Double, names: String) {
    ProchesWatch.watch(context, base, code, secret, since.toLong(), names)
  }

  @JavascriptInterface
  fun stop() {
    ProchesWatch.stop(context)
  }
}
`,
);


// Notifications poussées (Firebase Cloud Messaging, #22) : le relais prévient l'appareil dès
// qu'un message ou une demande arrive, appli fermée. L'appli relit alors le journal du profil
// (ProchesWatch.check) : une seule notification, avec le nom du proche, sans doublon avec la
// vérification de secours. Sans services Google (ou APK compilé sans google-services.json),
// Firebase n'est pas initialisé : tout passe en silence, la vérification de secours reste.
fs.writeFileSync(
  path.join(kotlinDir, "PushService.kt"),
  `package ${pkg}

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

object Push {
  private const val NOTIFY = 33

  /** Jeton de cet appareil inscrit sur le profil (une fois par jeton et par profil). */
  fun register(context: Context) {
    try {
      FirebaseMessaging.getInstance().token.addOnSuccessListener { token -> Thread { send(context, token) }.start() }
    } catch (e: Exception) {
      // pas de Firebase (services Google absents, APK sans configuration) : secours seul
    }
  }

  fun send(context: Context, token: String) {
    val prefs = ProchesWatch.prefs(context)
    val base = prefs.getString("base", null) ?: return
    val code = prefs.getString("code", null) ?: return
    val secret = prefs.getString("secret", null) ?: return
    val key = code + ":" + token
    if (prefs.getString("fcm", null) == key) return
    if (post(base + "/v1/profil/" + code + "/fcm", JSONObject().put("secret", secret).put("jeton", token))) {
      prefs.edit().putString("fcm", key).putString("fcmJeton", token).apply()
    }
  }

  /** Profil quitté ou notifications coupées : le relais oublie ce jeton. */
  fun unregister(context: Context) {
    val prefs = ProchesWatch.prefs(context)
    val base = prefs.getString("base", null) ?: return
    val code = prefs.getString("code", null) ?: return
    val secret = prefs.getString("secret", null) ?: return
    val token = prefs.getString("fcmJeton", null) ?: return
    Thread {
      try {
        post(base + "/v1/profil/" + code + "/fcmretirer", JSONObject().put("secret", secret).put("jeton", token))
      } catch (e: Exception) {
        // hors ligne : le relais l'oubliera quand Google le refusera
      }
    }.start()
  }

  private fun post(url: String, body: JSONObject): Boolean {
    val connection = URL(url).openConnection() as HttpURLConnection
    connection.requestMethod = "POST"
    connection.doOutput = true
    connection.connectTimeout = 15000
    connection.readTimeout = 15000
    connection.setRequestProperty("content-type", "application/json")
    connection.outputStream.use { it.write(body.toString().toByteArray()) }
    return connection.responseCode == 200
  }

  /** Relecture du journal impossible (réseau coupé juste après) : le titre envoyé par le relais. */
  fun fallback(context: Context, title: String, body: String) {
    if (ProchesWatch.visible || title.isBlank()) return
    val manager = context.getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel("proches") == null) {
      manager.createNotificationChannel(NotificationChannel("proches", "Messages et demandes des proches", NotificationManager.IMPORTANCE_DEFAULT))
    }
    val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      PendingIntent.getActivity(context, 6, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    val notification = Notification.Builder(context, "proches")
      .setSmallIcon(android.R.drawable.ic_dialog_email)
      .setContentTitle(title)
      .setContentText(body)
      .setContentIntent(open)
      .setAutoCancel(true)
      .build()
    manager.notify(NOTIFY, notification)
  }
}

class PushService : FirebaseMessagingService() {
  override fun onNewToken(token: String) {
    try {
      Push.send(this, token)
    } catch (e: Exception) {
      // hors ligne : réinscrit à la prochaine ouverture de l'appli
    }
  }

  override fun onMessageReceived(message: RemoteMessage) {
    // Déjà sur un fil d'arrière-plan (Firebase) : la relecture du journal peut s'y faire.
    try {
      ProchesWatch.check(this)
    } catch (e: Exception) {
      Push.fallback(this, message.data["titre"] ?: "", message.data["corps"] ?: "")
    }
  }
}
`,
);

// 3 bis. Personnalisation : icône de l'écran d'accueil, raccourci avec photo, mode sombre.
fs.writeFileSync(
  path.join(kotlinDir, "LookBridge.kt"),
  `package ${pkg}

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.content.res.Configuration
import android.graphics.BitmapFactory
import android.graphics.drawable.Icon
import android.os.Build
import android.webkit.JavascriptInterface
import java.io.File

class LookBridge(private val context: Context) {
  private val icons = listOf(${iconVariants.map((id) => `"${id}"`).join(", ")})

  private fun alias(id: String) = ComponentName(context, "${pkg}.Icon_" + id)

  @JavascriptInterface
  fun systemDark(): Boolean =
    (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

  @JavascriptInterface
  fun currentIcon(): String {
    val pm = context.packageManager
    for (id in icons) {
      val state = pm.getComponentEnabledSetting(alias(id))
      val enabled = state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED ||
        (state == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT && id == "origine")
      if (enabled) return id
    }
    return "origine"
  }

  /** Active l'icône choisie, puis désactive les autres : jamais d'instant sans icône. */
  @JavascriptInterface
  fun setIcon(id: String): Boolean {
    if (id !in icons) return false
    return try {
      val pm = context.packageManager
      pm.setComponentEnabledSetting(alias(id), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP)
      for (other in icons) {
        if (other != id) {
          pm.setComponentEnabledSetting(alias(other), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP)
        }
      }
      true
    } catch (e: Exception) {
      false
    }
  }

  @JavascriptInterface
  fun canPinShortcut(): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
      context.getSystemService(ShortcutManager::class.java)?.isRequestPinShortcutSupported == true

  /** Raccourci sur l'écran d'accueil avec l'image donnée (préparée par l'appli, dans son
   *  propre dossier : aucun autre fichier n'est accepté). Android demande confirmation. */
  @JavascriptInterface
  fun pinShortcut(label: String, path: String): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
    return try {
      val file = File(path).canonicalFile
      if (!file.isFile || !file.path.startsWith(context.dataDir.canonicalPath + File.separator)) return false
      val bitmap = BitmapFactory.decodeFile(file.path) ?: return false
      val manager = context.getSystemService(ShortcutManager::class.java) ?: return false
      if (!manager.isRequestPinShortcutSupported) return false
      val intent = Intent(context, MainActivity::class.java)
        .setAction(Intent.ACTION_MAIN)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      val info = ShortcutInfo.Builder(context, "photo-" + System.currentTimeMillis())
        .setShortLabel(label.trim().take(24).ifBlank { "Music Player" })
        .setIcon(Icon.createWithAdaptiveBitmap(bitmap))
        .setIntent(intent)
        .build()
      manager.requestPinShortcut(info, null)
    } catch (e: Exception) {
      false
    }
  }
}
`,
);

// 3 sexies. Lecteur plein écran sur l'écran verrouillé (option B, façon Apple Music, 0.15.0) :
// option désactivée d'office. Quand l'écran s'éteint avec un morceau chargé, une notification
// « plein écran » (seul moyen permis par Android 10+ pour ouvrir une activité depuis l'arrière-
// plan) prépare notre lecteur derrière l'écran noir ; au réveil, il s'affiche par-dessus
// l'écran verrouillé. Il ne montre que la lecture (pochette, titre, avancement, commandes) :
// rien d'autre de l'appli n'est accessible sans déverrouiller. Glisser vers le haut referme le
// lecteur et laisse l'écran de verrouillage d'Android, où l'on déverrouille comme d'habitude
// (retour testeurs du 01/12). La notification de lecture et les commandes d'Android restent
// comme avant.
fs.writeFileSync(
  path.join(kotlinDir, "LockPlayer.kt"),
  `package ${pkg}

import android.app.Activity
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RenderEffect
import android.graphics.Shader
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewOutlineProvider
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.TextClock
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

/** Réglage et autorisation du lecteur sur l'écran verrouillé. */
object LockScreen {
  private const val CHANNEL = "lockscreen"
  const val NOTIFY_ID = 71

  fun prefs(context: Context) = context.getSharedPreferences("ecran-verrouille", Context.MODE_PRIVATE)

  fun enabled(context: Context): Boolean = prefs(context).getBoolean("on", false)

  /** Android 14 et plus : la personne doit permettre les notifications plein écran à l'appli. */
  fun allowed(context: Context): Boolean =
    Build.VERSION.SDK_INT < 34 || context.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()

  /** Écran éteint avec un morceau chargé : le lecteur est préparé derrière l'écran noir. */
  fun onScreenOff(context: Context) {
    if (Build.VERSION.SDK_INT < 27 || !enabled(context) || !allowed(context) || MediaService.current() == null) return
    val manager = context.getSystemService(NotificationManager::class.java)
    val channel = NotificationChannel(CHANNEL, "Lecteur sur l'écran verrouillé", NotificationManager.IMPORTANCE_HIGH)
    channel.setSound(null, null)
    channel.enableVibration(false)
    channel.setShowBadge(false)
    channel.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    manager.createNotificationChannel(channel)
    val intent = Intent(context, LockPlayerActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)
    val pending = PendingIntent.getActivity(context, NOTIFY_ID, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val icon = context.resources.getIdentifier("ic_stat_music", "drawable", context.packageName)
      .takeIf { it != 0 } ?: android.R.drawable.ic_media_play
    val notification = Notification.Builder(context, CHANNEL)
      .setSmallIcon(icon)
      .setContentTitle("Lecture en cours")
      .setCategory(Notification.CATEGORY_TRANSPORT)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .setFullScreenIntent(pending, true)
      .setAutoCancel(true)
      .setTimeoutAfter(10_000)
      .build()
    try {
      manager.notify(NOTIFY_ID, notification)
    } catch (e: Exception) {
      // notifications coupées : le lecteur ne s'affichera simplement pas
    }
  }

  fun cancelNotice(context: Context) = context.getSystemService(NotificationManager::class.java).cancel(NOTIFY_ID)

  /** Réglage d'Android où la personne permet les notifications plein écran. */
  fun permissionIntent(context: Context): Intent =
    if (Build.VERSION.SDK_INT >= 34) {
      Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:" + context.packageName))
    } else {
      Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
    }
}

/** Réglage depuis la page (window.AndroidLockScreen). */
class LockScreenBridge(private val activity: Activity) {
  @JavascriptInterface
  fun available(): Boolean = Build.VERSION.SDK_INT >= 27

  @JavascriptInterface
  fun enabled(): Boolean = LockScreen.enabled(activity)

  @JavascriptInterface
  fun allowed(): Boolean = LockScreen.allowed(activity)

  @JavascriptInterface
  fun setEnabled(on: Boolean) {
    LockScreen.prefs(activity).edit().putBoolean("on", on).apply()
    if (on && !LockScreen.allowed(activity)) openPermission()
  }

  @JavascriptInterface
  fun openPermission() {
    activity.runOnUiThread {
      try {
        activity.startActivity(LockScreen.permissionIntent(activity))
      } catch (e: Exception) {
        activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + activity.packageName)))
      }
    }
  }
}

/** Commande dessinée (précédent, lecture/pause, suivant) : nette à toutes les tailles. */
class LockControl(context: Context, private val kind: String) : View(context) {
  var playing = false
    set(value) {
      field = value
      invalidate()
    }
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE }
  private val path = Path()

  private fun triangle(canvas: Canvas, x: Float, cy: Float, h: Float, right: Boolean) {
    val w = h * 0.86f
    path.reset()
    path.moveTo(x, cy - h / 2)
    path.lineTo(if (right) x + w else x - w, cy)
    path.lineTo(x, cy + h / 2)
    path.close()
    canvas.drawPath(path, paint)
  }

  override fun onDraw(canvas: Canvas) {
    val cx = width / 2f
    val cy = height / 2f
    val s = minOf(width, height) * 0.46f
    when (kind) {
      "toggle" ->
        if (playing) {
          val bar = s * 0.3f
          val gap = s * 0.26f
          canvas.drawRoundRect(cx - gap / 2 - bar, cy - s / 2, cx - gap / 2, cy + s / 2, bar / 4, bar / 4, paint)
          canvas.drawRoundRect(cx + gap / 2, cy - s / 2, cx + gap / 2 + bar, cy + s / 2, bar / 4, bar / 4, paint)
        } else {
          triangle(canvas, cx - s * 0.36f, cy, s, true)
        }
      "next" -> {
        val h = s * 0.62f
        triangle(canvas, cx - h * 0.86f, cy, h, true)
        triangle(canvas, cx, cy, h, true)
      }
      else -> {
        val h = s * 0.62f
        triangle(canvas, cx + h * 0.86f, cy, h, false)
        triangle(canvas, cx, cy, h, false)
      }
    }
  }
}

/**
 * Le lecteur affiché par-dessus l'écran verrouillé, sur le modèle d'Apple Music :
 * - vue « écran verrouillé » : la pochette remplit l'écran (léger mouvement pendant la
 *   lecture), heure et date en haut, panneau translucide en bas (titre, avancement, commandes) ;
 * - un appui sur la pochette ou le panneau ouvre la vue « lecteur » : la pochette rétrécit
 *   jusqu'à sa place dans la barre du haut, fond aux couleurs de la pochette, paroles
 *   synchronisées en grand, avancement et commandes en bas. Un appui sur la petite pochette
 *   (ou glisser vers le bas, ou retour) la fait grandir jusqu'au plein écran, comme dans
 *   Apple Music.
 * Glisser vers le haut (ou retour depuis la première vue) referme le lecteur : l'écran de
 * verrouillage d'Android reprend la main.
 */
class LockPlayerActivity : Activity() {
  private val main = Handler(Looper.getMainLooper())
  private lateinit var root: FrameLayout
  private lateinit var wallpaper: ImageView
  private lateinit var blurred: ImageView
  private lateinit var scrim: View
  private lateinit var lockView: LinearLayout
  private lateinit var playerView: LinearLayout
  private lateinit var heroCover: ImageView
  private lateinit var thumb: ImageView
  private val titles = mutableListOf<TextView>()
  private val artists = mutableListOf<TextView>()
  private val seeks = mutableListOf<SeekBar>()
  private val elapsedLabels = mutableListOf<TextView>()
  private val remainingLabels = mutableListOf<TextView>()
  private val toggles = mutableListOf<LockControl>()
  private lateinit var lyricsScroll: android.widget.ScrollView
  private lateinit var lyricsBox: LinearLayout
  private val lyricLines = mutableListOf<TextView>()
  private var lyricsKey: Any? = Unit
  private var activeLine = -2
  private var expanded = false
  private var dragging = false
  private var downY = 0f
  private var downX = 0f
  private var shownCover: Any? = Unit
  /** Copie de la pochette qui se déplace entre le plein écran et la barre du lecteur. */
  private var morph: ImageView? = null
  private var drift: android.animation.ValueAnimator? = null

  private val listener: () -> Unit = { main.post { render() } }
  private val tick = object : Runnable {
    override fun run() {
      refreshProgress()
      main.postDelayed(this, 250)
    }
  }

  /** Déverrouillé : le lecteur s'efface. Écran rallumé sans verrou : idem. */
  private val screen = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      when (intent.action) {
        Intent.ACTION_USER_PRESENT -> finish()
        Intent.ACTION_SCREEN_ON -> main.postDelayed({ if (!locked()) finish() }, 400)
      }
    }
  }

  private fun dp(v: Float): Int = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics).toInt()

  private fun locked(): Boolean = getSystemService(KeyguardManager::class.java).isKeyguardLocked

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (Build.VERSION.SDK_INT >= 27) {
      setShowWhenLocked(true)
      setTurnScreenOn(false)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
    }
    LockScreen.cancelNotice(this)
    WindowCompat.setDecorFitsSystemWindows(window, false)
    // Pochette jusque sous les barres d'état et de navigation, comme l'écran verrouillé.
    window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS)
    @Suppress("DEPRECATION")
    window.statusBarColor = Color.TRANSPARENT
    @Suppress("DEPRECATION")
    window.navigationBarColor = Color.TRANSPARENT
    if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
    if (Build.VERSION.SDK_INT >= 28) {
      window.attributes = window.attributes.apply { layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
    }
    setContentView(build())
    val filter = IntentFilter().apply {
      addAction(Intent.ACTION_USER_PRESENT)
      addAction(Intent.ACTION_SCREEN_ON)
    }
    if (Build.VERSION.SDK_INT >= 33) registerReceiver(screen, filter, Context.RECEIVER_NOT_EXPORTED) else registerReceiver(screen, filter)
  }

  private fun label(size: Float, alpha: Float, bold: Boolean = false): TextView =
    TextView(this).apply {
      setTextColor(Color.WHITE)
      this.alpha = alpha
      setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
      if (bold) paint.isFakeBoldText = true
      isSingleLine = true
      ellipsize = TextUtils.TruncateAt.END
    }

  private fun rounded(view: ImageView, radius: Float) {
    view.clipToOutline = true
    view.outlineProvider = object : ViewOutlineProvider() {
      override fun getOutline(v: View, outline: Outline) = outline.setRoundRect(0, 0, v.width, v.height, dp(radius).toFloat())
    }
  }

  /** Avancement (curseur et temps) et commandes, identiques dans les deux vues. */
  private fun transport(): LinearLayout {
    val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    val seek = SeekBar(this).apply {
      progressTintList = android.content.res.ColorStateList.valueOf(Color.WHITE)
      progressBackgroundTintList = android.content.res.ColorStateList.valueOf(0x55FFFFFF)
      thumbTintList = android.content.res.ColorStateList.valueOf(Color.WHITE)
      setPadding(dp(4f), dp(10f), dp(4f), dp(4f))
      setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
        override fun onProgressChanged(bar: SeekBar, value: Int, fromUser: Boolean) {
          if (fromUser) showTimes(value.toLong(), bar.max.toLong())
        }
        override fun onStartTrackingTouch(bar: SeekBar) {
          dragging = true
        }
        override fun onStopTrackingTouch(bar: SeekBar) {
          dragging = false
          MediaCommands.send("seek", bar.progress.toLong())
        }
      })
    }
    seeks.add(seek)
    box.addView(seek, LinearLayout.LayoutParams(-1, -2))
    val times = FrameLayout(this)
    val elapsed = label(12f, 0.7f).also { elapsedLabels.add(it) }
    val remaining = label(12f, 0.7f).also { remainingLabels.add(it) }
    times.addView(elapsed, FrameLayout.LayoutParams(-2, -2, Gravity.START))
    times.addView(remaining, FrameLayout.LayoutParams(-2, -2, Gravity.END))
    box.addView(times, LinearLayout.LayoutParams(-1, -2).apply { marginStart = dp(4f); marginEnd = dp(4f) })
    val controls = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
    }
    fun control(kind: String, size: Float, description: String, command: String): LockControl =
      LockControl(this, kind).apply {
        contentDescription = description
        isClickable = true
        setOnClickListener { MediaCommands.send(command) }
        controls.addView(this, LinearLayout.LayoutParams(dp(size), dp(size)).apply { marginStart = dp(18f); marginEnd = dp(18f) })
      }
    control("previous", 56f, "Précédent", "previous")
    toggles.add(control("toggle", 72f, "Lecture ou pause", "toggle"))
    control("next", 56f, "Suivant", "next")
    box.addView(controls, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(2f) })
    return box
  }

  private fun titleBlock(titleSize: Float): LinearLayout {
    val texts = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    texts.addView(label(titleSize, 1f, bold = true).also { titles.add(it) })
    texts.addView(label(titleSize - 3f, 0.72f).also { artists.add(it) })
    return texts
  }

  private fun build(): View {
    // Un glissement vers le haut commencé sur le panneau (ou un bouton) de la vue verrouillée
    // referme quand même le lecteur : le geste est repris dès qu'il est nettement vertical, sans
    // gêner les appuis ni la barre d'avancement (horizontale). Dans le lecteur, rien n'est repris :
    // les paroles défilent librement.
    root = object : FrameLayout(this) {
      override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) {
          MotionEvent.ACTION_DOWN -> {
            downY = ev.y
            downX = ev.x
          }
          MotionEvent.ACTION_MOVE -> {
            val dy = downY - ev.y
            if (!expanded && !dragging && dy > dp(24f) && dy > kotlin.math.abs(downX - ev.x) * 1.5f) return true
          }
        }
        return false
      }
    }
    root.setBackgroundColor(0xFF050B1E.toInt())
    // Fonds : pochette nette en plein écran (vue verrouillée), floutée (vue lecteur).
    wallpaper = ImageView(this).apply { scaleType = ImageView.ScaleType.CENTER_CROP }
    root.addView(wallpaper, FrameLayout.LayoutParams(-1, -1))
    blurred = ImageView(this).apply {
      scaleType = ImageView.ScaleType.CENTER_CROP
      alpha = 0f
      if (Build.VERSION.SDK_INT >= 31) setRenderEffect(RenderEffect.createBlurEffect(110f, 110f, Shader.TileMode.CLAMP))
    }
    root.addView(blurred, FrameLayout.LayoutParams(-1, -1))
    scrim = View(this).apply {
      background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, intArrayOf(0x88000000.toInt(), 0x00000000, 0x22000000, 0xCC000000.toInt()))
    }
    root.addView(scrim, FrameLayout.LayoutParams(-1, -1))

    // ---- Vue « écran verrouillé » ----
    lockView = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
    }
    val clockRow = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
    }
    clockRow.addView(TextClock(this).apply {
      format12Hour = "HH:mm"
      format24Hour = "HH:mm"
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
      paint.isFakeBoldText = true
    })
    clockRow.addView(TextClock(this).apply {
      format12Hour = "EEE d MMM"
      format24Hour = "EEE d MMM"
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
      setPadding(dp(10f), 0, 0, 0)
    })
    lockView.addView(clockRow, LinearLayout.LayoutParams(-1, -2))
    lockView.addView(View(this), LinearLayout.LayoutParams(1, 0, 1f))
    // Pochette en grand quand il n'y a pas d'image de fond (dégradé de l'appli).
    heroCover = ImageView(this).apply {
      scaleType = ImageView.ScaleType.FIT_CENTER
      visibility = View.GONE
    }
    val hero = (resources.displayMetrics.widthPixels * 0.42f).toInt()
    lockView.addView(heroCover, LinearLayout.LayoutParams(hero, hero))
    lockView.addView(View(this), LinearLayout.LayoutParams(1, 0, 1f))
    // Panneau translucide : un appui ouvre le lecteur complet.
    val card = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(18f), dp(14f), dp(18f), dp(8f))
      background = GradientDrawable().apply {
        cornerRadius = dp(26f).toFloat()
        setColor(0x66202020)
        setStroke(dp(1f), 0x33FFFFFF)
      }
      isClickable = true
      setOnClickListener { expand(true) }
      contentDescription = "Ouvrir le lecteur et les paroles"
    }
    card.addView(titleBlock(17f))
    card.addView(transport())
    lockView.addView(card, LinearLayout.LayoutParams(-1, -2))
    lockView.addView(label(12f, 0.65f).apply {
      text = "Glisser vers le haut pour revenir à l'écran de verrouillage"
      gravity = Gravity.CENTER
    }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(14f) })
    root.addView(lockView, FrameLayout.LayoutParams(-1, -1))

    // ---- Vue « lecteur » (paroles) ----
    playerView = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      visibility = View.INVISIBLE
      alpha = 0f
    }
    val head = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      isClickable = true
      setOnClickListener { expand(false) }
      contentDescription = "Agrandir la pochette"
    }
    thumb = ImageView(this).apply { scaleType = ImageView.ScaleType.CENTER_CROP }
    rounded(thumb, 8f)
    head.addView(thumb, LinearLayout.LayoutParams(dp(58f), dp(58f)).apply { marginEnd = dp(14f) })
    head.addView(titleBlock(17f), LinearLayout.LayoutParams(0, -2, 1f))
    playerView.addView(View(this).apply {
      background = GradientDrawable().apply {
        cornerRadius = dp(3f).toFloat()
        setColor(0x66FFFFFF)
      }
    }, LinearLayout.LayoutParams(dp(40f), dp(5f)).apply {
      gravity = Gravity.CENTER_HORIZONTAL
      bottomMargin = dp(14f)
    })
    playerView.addView(head, LinearLayout.LayoutParams(-1, -2))
    lyricsScroll = android.widget.ScrollView(this).apply {
      isVerticalScrollBarEnabled = false
      isVerticalFadingEdgeEnabled = true
      setFadingEdgeLength(dp(48f))
    }
    lyricsBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    lyricsScroll.addView(lyricsBox, FrameLayout.LayoutParams(-1, -2))
    playerView.addView(lyricsScroll, LinearLayout.LayoutParams(-1, 0, 1f).apply { topMargin = dp(18f); bottomMargin = dp(10f) })
    playerView.addView(transport())
    root.addView(playerView, FrameLayout.LayoutParams(-1, -1))

    for (view in listOf<View>(lockView, playerView)) {
      ViewCompat.setOnApplyWindowInsetsListener(view) { v, insets ->
        val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        v.setPadding(dp(22f), bars.top + dp(14f), dp(22f), bars.bottom + dp(12f))
        insets
      }
    }

    // Gestes : vers le haut = refermer (écran de verrouillage d'Android) ; vers le bas depuis le
    // lecteur = revenir ; simple appui sur la grande pochette = ouvrir le lecteur.
    root.setOnTouchListener { _, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downY = event.y
          downX = event.x
        }
        MotionEvent.ACTION_UP -> {
          val dy = downY - event.y
          val tap = kotlin.math.abs(dy) < dp(12f) && kotlin.math.abs(downX - event.x) < dp(12f)
          if (dy > dp(110f)) unlock() else if (expanded && dy < -dp(110f)) expand(false) else if (tap && !expanded) expand(true)
        }
      }
      true
    }
    return root
  }

  /** Passe d'une vue à l'autre : fondu, et la pochette se déplace entre le plein écran et sa
   *  place dans la barre du lecteur (comme dans Apple Music). */
  private fun expand(on: Boolean) {
    if (expanded == on) return
    expanded = on
    val show = if (on) playerView else lockView
    val hide = if (on) lockView else playerView
    show.visibility = View.VISIBLE
    show.animate().alpha(1f).setDuration(260).start()
    hide.animate().alpha(0f).setDuration(200).withEndAction { hide.visibility = View.INVISIBLE }.start()
    blurred.animate().alpha(if (on) 1f else 0f).setDuration(300).start()
    morphCover(on)
    if (on) {
      activeLine = -2
      refreshProgress()
    }
  }

  /** Copie de la pochette animée du plein écran vers la petite pochette (lecteur ouvert), ou
   *  l'inverse. Sans pochette, ou animations coupées dans Android : le fondu suffit. */
  private fun morphCover(toThumb: Boolean) {
    val art = shownCover as? android.graphics.Bitmap ?: return
    if (!android.animation.ValueAnimator.areAnimatorsEnabled() || root.width == 0) return
    morph?.let { root.removeView(it) }
    val where = IntArray(2)
    val origin = IntArray(2)
    thumb.getLocationInWindow(where)
    root.getLocationInWindow(origin)
    val small = android.graphics.RectF(
      (where[0] - origin[0]).toFloat(),
      (where[1] - origin[1]).toFloat(),
      (where[0] - origin[0] + thumb.width).toFloat(),
      (where[1] - origin[1] + thumb.height).toFloat(),
    )
    val big = android.graphics.RectF(0f, 0f, root.width.toFloat(), root.height.toFloat())
    val from = if (toThumb) big else small
    val to = if (toThumb) small else big
    val radiusSmall = dp(8f).toFloat()
    var radius = if (toThumb) 0f else radiusSmall
    val ghost = ImageView(this).apply {
      scaleType = ImageView.ScaleType.CENTER_CROP
      setImageBitmap(art)
      outlineProvider = object : ViewOutlineProvider() {
        override fun getOutline(view: View, outline: Outline) {
          outline.setRoundRect(0, 0, view.width, view.height, radius)
        }
      }
      clipToOutline = true
    }
    // Au-dessus du fond, sous les textes et commandes des deux vues.
    root.addView(ghost, root.indexOfChild(lockView), FrameLayout.LayoutParams(from.width().toInt(), from.height().toInt()).apply {
      leftMargin = from.left.toInt()
      topMargin = from.top.toInt()
    })
    morph = ghost
    thumb.alpha = 0f
    android.animation.ValueAnimator.ofFloat(0f, 1f).apply {
      duration = 380
      interpolator = android.view.animation.PathInterpolator(0.2f, 0f, 0f, 1f)
      addUpdateListener {
        val t = it.animatedValue as Float
        val lp = ghost.layoutParams as FrameLayout.LayoutParams
        lp.leftMargin = (from.left + (to.left - from.left) * t).toInt()
        lp.topMargin = (from.top + (to.top - from.top) * t).toInt()
        lp.width = (from.width() + (to.width() - from.width()) * t).toInt()
        lp.height = (from.height() + (to.height() - from.height()) * t).toInt()
        radius = if (toThumb) radiusSmall * t else radiusSmall * (1f - t)
        ghost.layoutParams = lp
        ghost.invalidateOutline()
      }
      addListener(object : android.animation.AnimatorListenerAdapter() {
        override fun onAnimationEnd(animation: android.animation.Animator) {
          thumb.alpha = 1f
          root.removeView(ghost)
          if (morph === ghost) morph = null
        }
      })
      start()
    }
  }

  /** Referme le lecteur : l'écran de verrouillage d'Android reprend la main, et l'on déverrouille
   *  comme d'habitude (avant : le déverrouillage était demandé tout de suite, ce qui menait
   *  droit à l'accueil sans code ou avec le visage ; retour testeurs du 01/12). */
  private fun unlock() {
    finish()
  }

  @Deprecated("Retour : revient à la première vue, puis à l'écran de verrouillage d'Android")
  override fun onBackPressed() {
    if (expanded) expand(false) else unlock()
  }

  override fun onResume() {
    super.onResume()
    MediaService.addListener(listener)
    render()
    main.post(tick)
  }

  override fun onPause() {
    MediaService.removeListener(listener)
    main.removeCallbacks(tick)
    drift?.pause()
    super.onPause()
  }

  override fun onDestroy() {
    drift?.cancel()
    try {
      unregisterReceiver(screen)
    } catch (e: Exception) {
    }
    super.onDestroy()
  }

  /** Mouvement lent de la pochette en fond pendant la lecture (sauf animations coupées). */
  private fun driftWallpaper(playing: Boolean) {
    if (!android.animation.ValueAnimator.areAnimatorsEnabled()) return
    val anim = drift ?: android.animation.ValueAnimator.ofFloat(1f, 1.09f).apply {
      duration = 18_000
      repeatMode = android.animation.ValueAnimator.REVERSE
      repeatCount = android.animation.ValueAnimator.INFINITE
      interpolator = android.view.animation.AccelerateDecelerateInterpolator()
      addUpdateListener {
        val v = it.animatedValue as Float
        wallpaper.scaleX = v
        wallpaper.scaleY = v
      }
      drift = this
    }
    if (playing) {
      if (!anim.isStarted) anim.start() else if (anim.isPaused) anim.resume()
    } else if (anim.isRunning) {
      anim.pause()
    }
  }

  private fun render() {
    val (info, _) = MediaService.current() ?: run {
      // Plus rien à lire : place à l'écran verrouillé normal.
      finish()
      return
    }
    titles.forEach { it.text = info.title }
    artists.forEach { it.text = info.artist }
    if (shownCover !== info.cover) {
      shownCover = info.cover
      val art = info.cover
      if (art != null) {
        wallpaper.background = null
        wallpaper.setImageBitmap(art)
        blurred.setImageBitmap(art)
        thumb.background = null
        thumb.imageTintList = null
        thumb.setPadding(0, 0, 0, 0)
        thumb.setImageBitmap(art)
        heroCover.visibility = View.GONE
      } else {
        // Morceau sans pochette : dégradé bleu de l'appli et note de musique.
        val gradient = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, intArrayOf(0xFF1F6BFF.toInt(), 0xFF0B1E5B.toInt(), 0xFF050B1E.toInt()))
        wallpaper.setImageDrawable(null)
        wallpaper.background = gradient
        blurred.setImageDrawable(null)
        val note = resources.getIdentifier("ic_stat_music", "drawable", packageName)
        heroCover.visibility = View.VISIBLE
        if (note != 0) heroCover.setImageResource(note)
        heroCover.imageTintList = android.content.res.ColorStateList.valueOf(0xCCFFFFFF.toInt())
        thumb.background = GradientDrawable(GradientDrawable.Orientation.TL_BR, intArrayOf(0xFF3AA8FF.toInt(), 0xFF1F3B8F.toInt()))
        thumb.setPadding(dp(14f), dp(14f), dp(14f), dp(14f))
        if (note != 0) thumb.setImageResource(note)
        thumb.imageTintList = android.content.res.ColorStateList.valueOf(Color.WHITE)
      }
    }
    toggles.forEach { it.playing = info.playing }
    seeks.forEach { it.max = info.durationMs.coerceAtLeast(1).toInt() }
    driftWallpaper(info.playing)
    renderLyrics()
    refreshProgress()
  }

  /** Paroles du morceau (synchronisées : une ligne par entrée ; sinon le texte tel quel). */
  private fun renderLyrics() {
    val lyrics = MediaService.lyrics()
    if (lyricsKey === lyrics) return
    lyricsKey = lyrics
    activeLine = -2
    lyricsBox.removeAllViews()
    lyricLines.clear()
    val lines = lyrics?.lines.orEmpty()
    if (lines.isNotEmpty()) {
      for (line in lines) {
        val view = TextView(this).apply {
          text = line.second.ifBlank { "♪" }
          setTextColor(Color.WHITE)
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 27f)
          paint.isFakeBoldText = true
          alpha = 0.3f
          setPadding(0, dp(9f), 0, dp(9f))
          setOnClickListener { MediaCommands.send("seek", line.first.coerceAtLeast(0)) }
        }
        lyricLines.add(view)
        lyricsBox.addView(view, LinearLayout.LayoutParams(-1, -2))
      }
      lyricsBox.addView(View(this), LinearLayout.LayoutParams(1, resources.displayMetrics.heightPixels / 3))
    } else {
      lyricsBox.addView(TextView(this).apply {
        text = lyrics?.plain?.takeIf { it.isNotBlank() } ?: "Pas de paroles pour ce morceau."
        setTextColor(Color.WHITE)
        alpha = 0.85f
        setTextSize(TypedValue.COMPLEX_UNIT_SP, if (lyrics?.plain.isNullOrBlank()) 18f else 22f)
        setLineSpacing(0f, 1.25f)
      }, LinearLayout.LayoutParams(-1, -2))
    }
  }

  private fun refreshProgress() {
    if (dragging) return
    val (info, at) = MediaService.current() ?: return
    val position = (info.positionMs + if (info.playing) SystemClock.elapsedRealtime() - at else 0L).coerceIn(0L, info.durationMs.coerceAtLeast(0L))
    seeks.forEach { it.progress = position.toInt() }
    showTimes(position, info.durationMs)
    if (expanded) highlight(position)
  }

  /** Ligne chantée en blanc plein, les autres estompées ; la ligne reste au tiers de l'écran. */
  private fun highlight(position: Long) {
    val lines = MediaService.lyrics()?.lines ?: return
    if (lines.isEmpty() || lyricLines.size != lines.size) return
    var index = -1
    for (i in lines.indices) if (lines[i].first <= position) index = i else break
    if (index == activeLine) return
    activeLine = index
    lyricLines.forEachIndexed { i, view ->
      view.animate().alpha(if (i == index) 1f else if (i < index) 0.2f else 0.3f).setDuration(220).start()
    }
    val target = lyricLines.getOrNull(index.coerceAtLeast(0)) ?: return
    lyricsScroll.post {
      lyricsScroll.smoothScrollTo(0, (target.top - lyricsScroll.height / 3).coerceAtLeast(0))
    }
  }

  private fun clock(ms: Long): String {
    val s = (ms / 1000).coerceAtLeast(0)
    return (s / 60).toString() + ":" + (s % 60).toString().padStart(2, '0')
  }

  private fun showTimes(position: Long, duration: Long) {
    elapsedLabels.forEach { it.text = clock(position) }
    remainingLabels.forEach { it.text = "-" + clock(duration - position) }
  }
}
`,
);

// 4. Icônes : icône adaptative dont le premier plan contient l'image entière dans la zone
// visible (sinon le lanceur la rogne et elle paraît grossie), fond = même image floutée.
const res = path.join(root, "res");
const iconSrc = path.resolve("src-tauri/icons/android");
for (const dir of fs.readdirSync(iconSrc)) {
  const out = path.join(res, dir);
  fs.mkdirSync(out, { recursive: true });
  for (const file of fs.readdirSync(path.join(iconSrc, dir))) {
    fs.copyFileSync(path.join(iconSrc, dir, file), path.join(out, file));
  }
}
const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_bg" />
    <foreground android:drawable="@mipmap/ic_launcher_fg" />
</adaptive-icon>
`;
const anydpiDirs = fs.readdirSync(res).filter((d) => d.startsWith("mipmap-anydpi"));
if (!anydpiDirs.includes("mipmap-anydpi-v26")) anydpiDirs.push("mipmap-anydpi-v26");
for (const dir of anydpiDirs) {
  fs.mkdirSync(path.join(res, dir), { recursive: true });
  for (const name of ["ic_launcher.xml", "ic_launcher_round.xml"]) {
    fs.writeFileSync(path.join(res, dir, name), adaptive);
  }
}
// Icônes au choix (scripts/render-icons.mjs) : calques adaptatifs et icône classique.
const variantsSrc = path.resolve("src-tauri/icons/android-variants");
for (const dir of fs.readdirSync(variantsSrc)) {
  const out = path.join(res, dir);
  fs.mkdirSync(out, { recursive: true });
  for (const file of fs.readdirSync(path.join(variantsSrc, dir))) {
    fs.copyFileSync(path.join(variantsSrc, dir, file), path.join(out, file));
  }
}
for (const id of iconVariants.filter((v) => v !== "origine")) {
  fs.writeFileSync(
    path.join(res, "mipmap-anydpi-v26", `ic_alt_${id}.xml`),
    `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_alt_${id}_bg" />
    <foreground android:drawable="@mipmap/ic_alt_${id}_fg" />
</adaptive-icon>
`,
  );
}
fs.mkdirSync(path.join(res, "xml"), { recursive: true });
fs.writeFileSync(
  path.join(res, "xml", "update_paths.xml"),
  `<?xml version="1.0" encoding="utf-8"?>
<paths>
    <cache-path name="updates" path="updates/" />
    <external-files-path name="downloads" path="Download/" />
</paths>
`,
);
fs.writeFileSync(
  path.join(res, "xml", "share_paths.xml"),
  `<?xml version="1.0" encoding="utf-8"?>
<paths>
    <cache-path name="partages" path="." />
</paths>
`,
);
fs.mkdirSync(path.join(res, "drawable"), { recursive: true });
fs.writeFileSync(
  path.join(res, "drawable", "ic_stat_music.xml"),
  `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp"
    android:viewportWidth="24" android:viewportHeight="24">
    <path android:fillColor="#FFFFFFFF"
        android:pathData="M12,3v10.55c-0.59,-0.34 -1.27,-0.55 -2,-0.55 -2.21,0 -4,1.79 -4,4s1.79,4 4,4 4,-1.79 4,-4V7h4V3h-6z" />
</vector>
`,
);

// Téléchargement sur téléphone : Python 3.11 (Chaquopy 17.2.0, MIT ; 3.11 est la dernière
// version offerte pour les quatre types de processeurs, armv7 compris) et yt-dlp.
const androidDir = path.resolve("src-tauri/gen/android");
const rootGradlePath = path.join(androidDir, "build.gradle.kts");
let rootGradle = fs.readFileSync(rootGradlePath, "utf8");
if (!rootGradle.includes("com.chaquo.python")) {
  const patched = rootGradle.replace(/(classpath\("com\.android\.tools\.build:gradle:[^"]+"\))/, '$1\n        classpath("com.chaquo.python:gradle:17.2.0")');
  if (patched === rootGradle) {
    console.error("build.gradle.kts : déclaration du plugin Android introuvable (Chaquopy non ajouté).");
    process.exit(1);
  }
  fs.writeFileSync(rootGradlePath, patched);
}
const appGradlePath = path.join(androidDir, "app", "build.gradle.kts");
let appGradle = fs.readFileSync(appGradlePath, "utf8");
if (!appGradle.includes("com.chaquo.python")) {
  const patched = appGradle.replace(/(id\("rust"\))/, '$1\n    id("com.chaquo.python")');
  if (patched === appGradle) {
    console.error("app/build.gradle.kts : bloc plugins introuvable (Chaquopy non ajouté).");
    process.exit(1);
  }
  appGradle = `${patched}
chaquopy {
    defaultConfig {
        version = "3.11"
        // Pas de Python sur la machine de compilation : les sources partent telles quelles.
        pyc {
            src = false
        }
    }
}
`;
  fs.writeFileSync(appGradlePath, appGradle);
}
// Firebase (notifications poussées) : bibliothèque toujours là, plugin seulement avec la
// configuration du projet Firebase, jamais dans le dépôt : variable GOOGLE_SERVICES_JSON (CI,
// secret GitHub) ou fichier du PC de compilation (~/.music-player-android).
const googleServices =
  process.env.GOOGLE_SERVICES_JSON?.trim() ||
  (() => {
    const local = path.join(os.homedir(), ".music-player-android", "google-services.json");
    return fs.existsSync(local) ? fs.readFileSync(local, "utf8") : "";
  })();
rootGradle = fs.readFileSync(rootGradlePath, "utf8");
if (!rootGradle.includes("com.google.gms:google-services")) {
  fs.writeFileSync(rootGradlePath, rootGradle.replace(/(classpath\("com\.android\.tools\.build:gradle:[^"]+"\))/, '$1\n        classpath("com.google.gms:google-services:4.4.2")'));
}
appGradle = fs.readFileSync(appGradlePath, "utf8");
if (!appGradle.includes("firebase-messaging")) {
  appGradle = appGradle.replace(/dependencies \{/, 'dependencies {\n    implementation("com.google.firebase:firebase-messaging:24.1.0")');
}
if (googleServices && !appGradle.includes("com.google.gms.google-services")) {
  appGradle = appGradle.replace(/(id\("rust"\))/, '$1\n    id("com.google.gms.google-services")');
}
fs.writeFileSync(appGradlePath, appGradle);
if (googleServices) {
  JSON.parse(googleServices); // configuration abîmée : erreur claire plutôt qu'un APK sans push
  fs.writeFileSync(path.join(androidDir, "app", "google-services.json"), googleServices);
} else {
  console.warn("google-services.json absent : APK sans notifications poussées (vérification de secours seule).");
}
// Appelé seulement depuis Rust (JNI) : sans cette règle, l'optimiseur de la version publiée
// (R8) retire ses méthodes, qui semblent inutilisées.
fs.writeFileSync(
  path.join(androidDir, "app", "proguard-ytdlp.pro"),
  `-keep class ${pkg}.YtDlpBridge { *; }
`,
);
const pythonDir = path.join(root, "python");
fs.mkdirSync(pythonDir, { recursive: true });
fs.copyFileSync(path.resolve("src-tauri/android/python/mp_ytdlp.py"), path.join(pythonDir, "mp_ytdlp.py"));
fs.writeFileSync(
  path.join(kotlinDir, "YtDlpBridge.kt"),
  `package ${pkg}

import android.content.Context
import com.chaquo.python.PyObject
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform

/**
 * Téléchargement sur téléphone : appelé par Rust (JNI, src-tauri/src/fetch/android.rs), fait
 * tourner yt-dlp dans Python (Chaquopy) par notre module mp_ytdlp.py. Les erreurs reviennent
 * en texte (« ERREUR:… ») plutôt qu'en exceptions, plus simples à traverser par JNI.
 */
object YtDlpBridge {
  @Volatile private var context: Context? = null

  fun init(ctx: Context) {
    context = ctx.applicationContext
  }

  private fun module(): PyObject {
    val ctx = context ?: throw IllegalStateException("Appli pas encore prête")
    synchronized(this) {
      if (!Python.isStarted()) Python.start(AndroidPlatform(ctx))
    }
    return Python.getInstance().getModule("mp_ytdlp")
  }

  private fun text(block: () -> String): String =
    try {
      block()
    } catch (e: Throwable) {
      "ERREUR:" + (e.message ?: e.toString())
    }

  @JvmStatic
  fun search(zip: String, query: String): String = text { module().callAttr("search", zip, query).toString() }

  @JvmStatic
  fun download(zip: String, url: String, dir: String): String = text { module().callAttr("download", zip, url, dir).toString() }

  @JvmStatic
  fun progress(): Double =
    try {
      module().callAttr("progress").toDouble()
    } catch (e: Throwable) {
      -1.0
    }

  @JvmStatic
  fun cancel() {
    try {
      module().callAttr("cancel")
    } catch (e: Throwable) {
    }
  }
}
`,
);

console.log(
  `Android : manifeste, activité, service de lecture et icônes complétés (paquet ${pkg}, ${anydpiDirs.join(", ")})`,
);
