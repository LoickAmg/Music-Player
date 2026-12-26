//! Pochette officielle d'un morceau, cherchée dans les catalogues publics d'iTunes puis de
//! Deezer (gratuits, sans clé ni compte) : seuls le titre et l'artiste sont envoyés. Le meilleur résultat est choisi
//! avec la même correspondance que les téléchargements (titre, artiste, durée) ; l'image est
//! demandée en 600 × 600, carrée, sans bandes noires. Sert après chaque téléchargement et au
//! bouton « Retrouver les pochettes » ; la vignette YouTube ne vient qu'en secours
//! (`library::backfill_cover`).

use std::io::Read;
use std::time::Duration;

use serde::Deserialize;

use crate::fetch::matching::{same_album, score_match, TrackInfo};
use crate::library::{UNKNOWN_ALBUM, UNKNOWN_ARTIST};

const SEARCH: &str = "https://itunes.apple.com/search";
const DEEZER: &str = "https://api.deezer.com/search";
const USER_AGENT: &str = "MusicPlayer (https://github.com/LoickAmg/Music-Player)";
/// Taille demandée au catalogue (il sert la même image à la taille voulue).
const SIZE: &str = "600x600bb";

#[derive(Debug, Deserialize)]
struct SearchReply {
    #[serde(default)]
    results: Vec<Song>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Song {
    #[serde(default)]
    track_name: String,
    #[serde(default)]
    artist_name: String,
    #[serde(default)]
    track_time_millis: Option<f64>,
    #[serde(default)]
    artwork_url100: Option<String>,
    /// Album où le catalogue range ce morceau : l'album d'origine, un single… ou une compilation.
    #[serde(default)]
    collection_name: String,
    /// Artiste de cet album, quand il diffère (« Various Artists » pour une compilation).
    #[serde(default)]
    collection_artist_name: String,
}

/// Réponse de Deezer : morceaux, avec la pochette de leur album.
#[derive(Debug, Deserialize)]
struct DeezerReply {
    #[serde(default)]
    data: Vec<DeezerSong>,
}

#[derive(Debug, Clone, Deserialize)]
struct DeezerSong {
    #[serde(default)]
    title: String,
    #[serde(default)]
    duration: Option<f64>,
    #[serde(default)]
    artist: DeezerName,
    #[serde(default)]
    album: DeezerAlbum,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct DeezerName {
    #[serde(default)]
    name: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct DeezerAlbum {
    /// 500 × 500, carrée.
    #[serde(default)]
    cover_big: Option<String>,
    #[serde(default)]
    title: String,
}

impl From<&DeezerSong> for Song {
    fn from(d: &DeezerSong) -> Self {
        Song {
            track_name: d.title.clone(),
            artist_name: d.artist.name.clone(),
            track_time_millis: d.duration.map(|s| s * 1000.0),
            artwork_url100: d.album.cover_big.clone(),
            collection_name: d.album.title.clone(),
            collection_artist_name: String::new(),
        }
    }
}

/// Délais larges : depuis certaines connexions (mesuré au Bénin), une seule recherche prend 5 à
/// 9 s. La recherche se fait en arrière-plan, après le téléchargement : rien n'attend à l'écran.
fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(40)))
        .http_status_as_error(false)
        .build()
        .into()
}

/// Mots d'un album qui rassemble les morceaux de plusieurs artistes (compilation, playlist
/// éditoriale) : sa pochette n'est celle d'aucun d'eux.
const COMPILATION_WORDS: &[&str] = &["hits", "compilation", "playlist", "various", "tubes", "best of", "top 50", "top 100", "now that"];

fn looks_like_compilation(song: &Song) -> bool {
    let artist = song.collection_artist_name.to_lowercase();
    let album = song.collection_name.to_lowercase();
    artist.contains("various") || artist.contains("multi-interpr") || artist.contains("artistes divers") || COMPILATION_WORDS.iter().any(|w| album.contains(w))
}

/// La pochette de ce résultat est-elle celle du morceau ? Retour du 05/12 : « Signaler » (album
/// Ipséité) avait reçu l'image de la compilation « French Heat Hits », où le catalogue avait
/// trouvé le titre. Avec un vrai nom d'album, seul ce même album (ou le single du même titre)
/// convient ; sans, tout sauf une compilation.
fn album_fits(song: &Song, title: &str, artist: &str, album: Option<&str>) -> bool {
    match album {
        Some(album) => {
            let candidate_artist = if song.collection_artist_name.is_empty() { &song.artist_name } else { &song.collection_artist_name };
            same_album(album, artist, &song.collection_name, candidate_artist) || (!looks_like_compilation(song) && same_album(title, artist, &song.collection_name, candidate_artist))
        }
        None => !looks_like_compilation(song),
    }
}

/// Adresse de la pochette 600 × 600 du résultat qui correspond le mieux, ou `None`.
fn artwork_candidates(songs: &[Song], title: &str, artist: &str, album: Option<&str>, duration_secs: Option<f64>) -> Vec<String> {
    let wanted = TrackInfo { title, artist, duration_secs };
    let mut candidates: Vec<_> = songs
        .iter()
        .filter(|song| album_fits(song, title, artist, album))
        .filter_map(|song| {
            let art = song.artwork_url100.as_deref()?;
            let candidate = TrackInfo {
                title: &song.track_name,
                artist: &song.artist_name,
                duration_secs: song.track_time_millis.map(|ms| ms / 1000.0),
            };
            let mut score = score_match(wanted, candidate);
            // Certains catalogues omettent la durée. Sans elle, exiger une
            // correspondance forte du titre et de l'artiste avant de retenir l'image.
            if candidate.duration_secs.is_none_or(|d| !d.is_finite() || d <= 0.0) && !artist.trim().is_empty() {
                let without_duration = score_match(TrackInfo { duration_secs: None, ..wanted }, candidate);
                if without_duration.title_similarity >= 0.99 && without_duration.artist_similarity >= 0.9 {
                    score = without_duration;
                }
            }
            score.accepted.then(|| (score.total, art.replace("100x100bb", SIZE)))
        })
        .collect();
    candidates.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut seen = std::collections::HashSet::new();
    candidates.into_iter().filter_map(|(_, url)| seen.insert(url.clone()).then_some(url)).collect()
}

#[cfg(test)]
fn best_artwork(songs: &[Song], title: &str, artist: &str, album: Option<&str>, duration_secs: Option<f64>) -> Option<String> {
    artwork_candidates(songs, title, artist, album, duration_secs).into_iter().next()
}

/// Pochette officielle (JPEG) du morceau, ou `None` : pas de réseau, catalogues muets, ou aucun
/// résultat assez proche (on ne met jamais la pochette d'un autre morceau). iTunes d'abord,
/// Deezer ensuite (il connaît mieux certains artistes africains et francophones).
/// `album` : le nom d'album des étiquettes, s'il y en a un vrai ; la pochette doit être la sienne.
pub fn album_art(title: &str, artist: &str, album: &str, duration_secs: Option<f64>) -> Option<Vec<u8>> {
    let title = title.trim();
    if title.is_empty() {
        return None;
    }
    let artist = if artist == UNKNOWN_ARTIST { "" } else { artist.trim() };
    let album = Some(album.trim()).filter(|a| !a.is_empty() && *a != UNKNOWN_ALBUM && !artist.is_empty());
    let term = format!("{artist} {title}").trim().to_string();
    let agent = agent();
    // Une adresse trouvée peut être indisponible sur ce réseau. Essayer
    // effectivement l'image avant de passer au catalogue suivant.
    itunes_artwork(&agent, &term, title, artist, album, duration_secs)
        .and_then(|urls| urls.into_iter().find_map(|url| download_image(&agent, &url)))
        .or_else(|| {
            deezer_artwork(&agent, &term, title, artist, album, duration_secs)
                .and_then(|urls| urls.into_iter().find_map(|url| download_image(&agent, &url)))
        })
}

/// Album trouvé dans un catalogue : nom, artiste, pochette.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AlbumHit {
    #[serde(default)]
    collection_name: String,
    #[serde(default)]
    artist_name: String,
    #[serde(default)]
    artwork_url100: Option<String>,
}

#[derive(Debug, Deserialize)]
struct AlbumReply {
    #[serde(default)]
    results: Vec<AlbumHit>,
}

#[derive(Debug, Deserialize)]
struct DeezerAlbumReply {
    #[serde(default)]
    data: Vec<DeezerAlbumHit>,
}

#[derive(Debug, Deserialize)]
struct DeezerAlbumHit {
    #[serde(default)]
    title: String,
    #[serde(default)]
    artist: DeezerName,
    #[serde(default)]
    cover_big: Option<String>,
}

/// Pochette du premier album qui est bien le même (nom et artiste), en 600 × 600.
fn best_album(hits: &[AlbumHit], album: &str, artist: &str) -> Option<String> {
    hits.iter()
        .filter(|h| same_album(album, artist, &h.collection_name, &h.artist_name))
        .find_map(|h| h.artwork_url100.as_deref())
        .map(|art| art.replace("100x100bb", SIZE))
}

/// Pochette officielle de l'album du morceau, quand le morceau lui-même n'a pas été retrouvé
/// (étiquette mal orthographiée, piste absente du catalogue) : tous les morceaux d'un album
/// partagent sa pochette. Seulement avec un vrai nom d'album et un artiste connus, et le même
/// album chez le même artiste (`same_album`).
pub fn album_cover(album: &str, artist: &str) -> Option<Vec<u8>> {
    let (album, artist) = (album.trim(), artist.trim());
    if album.is_empty() || album == UNKNOWN_ALBUM || artist.is_empty() || artist == UNKNOWN_ARTIST {
        return None;
    }
    let term = format!("{artist} {album}");
    let agent = agent();
    let itunes = || -> Option<String> {
        let mut reply = agent.get(SEARCH).header("User-Agent", USER_AGENT).query("term", &term).query("media", "music").query("entity", "album").query("limit", "10").call().ok()?;
        if reply.status().as_u16() != 200 {
            return None;
        }
        let body: AlbumReply = reply.body_mut().with_config().limit(2 * 1024 * 1024).read_json().ok()?;
        best_album(&body.results, album, artist)
    };
    let deezer = || -> Option<String> {
        let mut reply = agent.get("https://api.deezer.com/search/album").header("User-Agent", USER_AGENT).query("q", &term).query("limit", "10").call().ok()?;
        if reply.status().as_u16() != 200 {
            return None;
        }
        let body: DeezerAlbumReply = reply.body_mut().with_config().limit(2 * 1024 * 1024).read_json().ok()?;
        let hits: Vec<AlbumHit> = body.data.into_iter().map(|d| AlbumHit { collection_name: d.title, artist_name: d.artist.name, artwork_url100: d.cover_big }).collect();
        best_album(&hits, album, artist)
    };
    itunes()
        .and_then(|url| download_image(&agent, &url))
        .or_else(|| deezer().and_then(|url| download_image(&agent, &url)))
}

fn itunes_artwork(agent: &ureq::Agent, term: &str, title: &str, artist: &str, album: Option<&str>, duration_secs: Option<f64>) -> Option<Vec<String>> {
    let mut reply = agent
        .get(SEARCH)
        .header("User-Agent", USER_AGENT)
        .query("term", term)
        .query("media", "music")
        .query("entity", "song")
        .query("limit", "15")
        .call()
        .ok()?;
    if reply.status().as_u16() != 200 {
        return None;
    }
    let body: SearchReply = reply.body_mut().with_config().limit(2 * 1024 * 1024).read_json().ok()?;
    Some(artwork_candidates(&body.results, title, artist, album, duration_secs))
}

fn deezer_artwork(agent: &ureq::Agent, term: &str, title: &str, artist: &str, album: Option<&str>, duration_secs: Option<f64>) -> Option<Vec<String>> {
    let mut reply = agent.get(DEEZER).header("User-Agent", USER_AGENT).query("q", term).query("limit", "15").call().ok()?;
    if reply.status().as_u16() != 200 {
        return None;
    }
    let body: DeezerReply = reply.body_mut().with_config().limit(2 * 1024 * 1024).read_json().ok()?;
    let songs: Vec<Song> = body.data.iter().map(Song::from).collect();
    Some(artwork_candidates(&songs, title, artist, album, duration_secs))
}

fn download_image(agent: &ureq::Agent, url: &str) -> Option<Vec<u8>> {
    let mut image = agent.get(url).header("User-Agent", USER_AGENT).call().ok()?;
    if image.status().as_u16() != 200 {
        return None;
    }
    let mut bytes = Vec::new();
    image.body_mut().with_config().limit(4 * 1024 * 1024).reader().read_to_end(&mut bytes).ok()?;
    // Une vraie image JPEG ou PNG, pas une page d'erreur.
    let is_image = bytes.starts_with(&[0xFF, 0xD8, 0xFF]) || bytes.starts_with(&[0x89, b'P', b'N', b'G']);
    is_image.then_some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn songs(json: &str) -> Vec<Song> {
        serde_json::from_str::<SearchReply>(json).expect("réponse du catalogue").results
    }

    const REPLY: &str = r#"{"resultCount":3,"results":[
        {"trackName":"Blinding Lights (Remix)","artistName":"Cover Band","trackTimeMillis":240000,"artworkUrl100":"https://is1.example/remix/100x100bb.jpg"},
        {"trackName":"Blinding Lights","artistName":"The Weeknd","trackTimeMillis":200040,"artworkUrl100":"https://is1.example/weeknd/100x100bb.jpg"},
        {"trackName":"Save Your Tears","artistName":"The Weeknd","trackTimeMillis":215000,"artworkUrl100":"https://is1.example/tears/100x100bb.jpg"}
    ]}"#;

    #[test]
    fn picks_the_matching_song_and_asks_for_the_large_square_image() {
        let url = best_artwork(&songs(REPLY), "Blinding Lights", "The Weeknd", None, Some(201.0));
        assert_eq!(url.as_deref(), Some("https://is1.example/weeknd/600x600bb.jpg"));
    }

    #[test]
    fn never_takes_the_cover_of_another_song() {
        assert_eq!(best_artwork(&songs(REPLY), "Starboy", "The Weeknd", None, Some(230.0)), None);
        assert_eq!(best_artwork(&songs(r#"{"resultCount":0,"results":[]}"#), "Blinding Lights", "The Weeknd", None, None), None);
    }

    /// Retour du 05/12 : « Signaler » (Damso, album Ipséité) avait reçu la pochette d'une
    /// compilation Deezer qui contient le titre.
    const SIGNALER: &str = r#"{"data":[
        {"title":"Ε. Signaler","duration":215,"artist":{"name":"Damso"},"album":{"title":"French Heat Hits","cover_big":"https://cdn.example/compil/500x500.jpg"}},
        {"title":"Ε. Signaler","duration":215,"artist":{"name":"Damso"},"album":{"title":"Ipséité","cover_big":"https://cdn.example/ipseite/500x500.jpg"}}
    ]}"#;

    fn deezer(json: &str) -> Vec<Song> {
        let reply: DeezerReply = serde_json::from_str(json).expect("réponse de Deezer");
        reply.data.iter().map(Song::from).collect()
    }

    #[test]
    fn takes_the_cover_of_the_track_album_never_a_compilation() {
        let all = deezer(SIGNALER);
        assert_eq!(best_artwork(&all, "Ε. Signaler", "Damso", Some("Ipséité"), Some(215.0)).as_deref(), Some("https://cdn.example/ipseite/500x500.jpg"));
        // Seule la compilation connaît le titre : rien (la recherche de l'album prend le relais).
        let compil_only = deezer(&SIGNALER.replace("\"Ipséité\"", "\"French Heat Hits\""));
        assert_eq!(best_artwork(&compil_only, "Ε. Signaler", "Damso", Some("Ipséité"), Some(215.0)), None);
        // Sans nom d'album dans les étiquettes : une compilation n'est pas prise non plus.
        assert_eq!(best_artwork(&compil_only, "Ε. Signaler", "Damso", None, Some(215.0)), None);
        assert_eq!(best_artwork(&all, "Ε. Signaler", "Damso", None, Some(215.0)).as_deref(), Some("https://cdn.example/ipseite/500x500.jpg"));
    }

    #[test]
    fn a_single_of_the_same_title_or_an_itunes_compilation() {
        let single = r#"{"results":[{"trackName":"Blinding Lights","artistName":"The Weeknd","trackTimeMillis":200040,"collectionName":"Blinding Lights - Single","artworkUrl100":"https://is1.example/single/100x100bb.jpg"}]}"#;
        assert_eq!(best_artwork(&songs(single), "Blinding Lights", "The Weeknd", Some("After Hours"), Some(200.0)).as_deref(), Some("https://is1.example/single/600x600bb.jpg"));
        let compil = r#"{"results":[{"trackName":"Blinding Lights","artistName":"The Weeknd","collectionArtistName":"Various Artists","trackTimeMillis":200040,"collectionName":"Summer 2020","artworkUrl100":"https://is1.example/compil/100x100bb.jpg"}]}"#;
        assert_eq!(best_artwork(&songs(compil), "Blinding Lights", "The Weeknd", None, Some(200.0)), None);
        assert_eq!(best_artwork(&songs(compil), "Blinding Lights", "The Weeknd", Some("After Hours"), Some(200.0)), None);
    }

    /// Réseau : la pochette de « Signaler » est celle de l'album Ipséité, pas d'une compilation.
    /// `MP_POCHETTE` : fichier où l'écrire pour la regarder.
    #[test]
    #[ignore]
    fn vraie_pochette_sans_compilation() {
        let art = album_art("Ε. Signaler", "Damso", "Ipséité", Some(202.0)).expect("pochette trouvée");
        if let Ok(path) = std::env::var("MP_POCHETTE") {
            std::fs::write(path, &art).expect("écriture");
        }
    }

    #[test]
    fn ignores_results_without_artwork() {
        let json = r#"{"results":[{"trackName":"Blinding Lights","artistName":"The Weeknd","trackTimeMillis":200040}]}"#;
        assert_eq!(best_artwork(&songs(json), "Blinding Lights", "The Weeknd", None, Some(200.0)), None);
    }

    #[test]
    fn accepts_missing_catalogue_duration_only_with_strong_identity() {
        let results = songs(r#"{"results":[
            {"trackName":"Blinding Lights","artistName":"The Weeknd","collectionName":"After Hours","artworkUrl100":"https://example/one/100x100bb.jpg"},
            {"trackName":"Blinding Lights","artistName":"Someone Else","collectionName":"After Hours","artworkUrl100":"https://example/wrong.jpg"},
            {"trackName":"Blinding Lights (Remix)","artistName":"The Weeknd","collectionName":"After Hours","artworkUrl100":"https://example/remix.jpg"}
        ]}"#);
        assert_eq!(
            artwork_candidates(&results, "Blinding Lights", "The Weeknd", Some("After Hours"), Some(200.0)),
            vec!["https://example/one/600x600bb.jpg"]
        );
    }

    #[test]
    fn returns_distinct_matching_images_in_score_order() {
        let results = songs(r#"{"results":[
            {"trackName":"Blinding Lights","artistName":"The Weeknd","trackTimeMillis":200000,"artworkUrl100":"https://example/one/100x100bb.jpg"},
            {"trackName":"Blinding Lights","artistName":"The Weeknd","trackTimeMillis":200000,"artworkUrl100":"https://example/one/100x100bb.jpg"},
            {"trackName":"Blinding Lights","artistName":"The Weeknd","artworkUrl100":"https://example/two/100x100bb.jpg"}
        ]}"#);
        assert_eq!(
            artwork_candidates(&results, "Blinding Lights", "The Weeknd", None, Some(200.0)),
            vec!["https://example/one/600x600bb.jpg", "https://example/two/600x600bb.jpg"]
        );
    }

    #[test]
    fn deezer_results_go_through_the_same_matching() {
        let json = r#"{"data":[
            {"title":"Don't","duration":200,"artist":{"name":"Bryson Tiller"},"album":{"cover_big":"https://cdn.example/dont/500x500.jpg"}},
            {"title":"The Chipmunk Song","duration":147,"artist":{"name":"Bryson Tiller"},"album":{"cover_big":"https://cdn.example/other/500x500.jpg"}}
        ]}"#;
        let reply: DeezerReply = serde_json::from_str(json).expect("réponse de Deezer");
        let songs: Vec<Song> = reply.data.iter().map(Song::from).collect();
        assert_eq!(best_artwork(&songs, "Don't", "Bryson Tiller", None, Some(199.0)).as_deref(), Some("https://cdn.example/dont/500x500.jpg"));
    }

    #[test]
    fn album_cover_only_for_the_same_album() {
        let reply: AlbumReply = serde_json::from_str(
            r#"{"results":[
            {"collectionName":"Cuphead - The Delicious Last Course (Original Soundtrack)","artistName":"Kristofer Maddigan","artworkUrl100":"https://is1.example/dlc/100x100bb.jpg"},
            {"collectionName":"Cuphead (Original Soundtrack)","artistName":"Kristofer Maddigan","artworkUrl100":"https://is1.example/ost/100x100bb.jpg"}
        ]}"#,
        )
        .expect("réponse du catalogue");
        assert_eq!(best_album(&reply.results, "Cuphead - Original Soundtrack", "Kristofer Maddigan").as_deref(), Some("https://is1.example/ost/600x600bb.jpg"));
        assert_eq!(best_album(&reply.results, "Cuphead - Original Soundtrack", "Autre Artiste"), None);
        assert_eq!(album_cover(UNKNOWN_ALBUM, "Kristofer Maddigan"), None);
    }

    /// Essai réel (réseau) : `cargo test --lib -- --ignored --nocapture vraie_pochette_album`.
    #[test]
    #[ignore]
    fn vraie_pochette_album() {
        let art = album_cover("Cuphead - Original Soundtrack", "Kristofer Maddigan").expect("pochette de l'album trouvée");
        println!("pochette d'album : {} octets", art.len());
        assert!(art.len() > 10_000);
    }

    /// Essai réel (réseau) : `cargo test --lib -- --ignored --nocapture vraie_pochette`.
    #[test]
    #[ignore]
    fn vraie_pochette() {
        let art = album_art("Blinding Lights", "The Weeknd", "After Hours", Some(200.0)).expect("pochette trouvée");
        println!("pochette : {} octets", art.len());
        assert!(art.len() > 10_000);
    }
}
