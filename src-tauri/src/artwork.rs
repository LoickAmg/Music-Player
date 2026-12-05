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
}

impl From<&DeezerSong> for Song {
    fn from(d: &DeezerSong) -> Self {
        Song {
            track_name: d.title.clone(),
            artist_name: d.artist.name.clone(),
            track_time_millis: d.duration.map(|s| s * 1000.0),
            artwork_url100: d.album.cover_big.clone(),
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

/// Adresse de la pochette 600 × 600 du résultat qui correspond le mieux, ou `None`.
fn best_artwork(songs: &[Song], title: &str, artist: &str, duration_secs: Option<f64>) -> Option<String> {
    let wanted = TrackInfo { title, artist, duration_secs };
    songs
        .iter()
        .filter_map(|song| {
            let art = song.artwork_url100.as_deref()?;
            let candidate = TrackInfo {
                title: &song.track_name,
                artist: &song.artist_name,
                duration_secs: song.track_time_millis.map(|ms| ms / 1000.0),
            };
            let score = score_match(wanted, candidate);
            score.accepted.then(|| (score.total, art.replace("100x100bb", SIZE)))
        })
        .max_by(|a, b| a.0.total_cmp(&b.0))
        .map(|(_, url)| url)
}

/// Pochette officielle (JPEG) du morceau, ou `None` : pas de réseau, catalogues muets, ou aucun
/// résultat assez proche (on ne met jamais la pochette d'un autre morceau). iTunes d'abord,
/// Deezer ensuite (il connaît mieux certains artistes africains et francophones).
pub fn album_art(title: &str, artist: &str, duration_secs: Option<f64>) -> Option<Vec<u8>> {
    let title = title.trim();
    if title.is_empty() {
        return None;
    }
    let artist = if artist == UNKNOWN_ARTIST { "" } else { artist.trim() };
    let term = format!("{artist} {title}").trim().to_string();
    let agent = agent();
    let url = itunes_artwork(&agent, &term, title, artist, duration_secs).or_else(|| deezer_artwork(&agent, &term, title, artist, duration_secs))?;
    download_image(&agent, &url)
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
    let url = itunes().or_else(deezer)?;
    download_image(&agent, &url)
}

fn itunes_artwork(agent: &ureq::Agent, term: &str, title: &str, artist: &str, duration_secs: Option<f64>) -> Option<String> {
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
    best_artwork(&body.results, title, artist, duration_secs)
}

fn deezer_artwork(agent: &ureq::Agent, term: &str, title: &str, artist: &str, duration_secs: Option<f64>) -> Option<String> {
    let mut reply = agent.get(DEEZER).header("User-Agent", USER_AGENT).query("q", term).query("limit", "15").call().ok()?;
    if reply.status().as_u16() != 200 {
        return None;
    }
    let body: DeezerReply = reply.body_mut().with_config().limit(2 * 1024 * 1024).read_json().ok()?;
    let songs: Vec<Song> = body.data.iter().map(Song::from).collect();
    best_artwork(&songs, title, artist, duration_secs)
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
        let url = best_artwork(&songs(REPLY), "Blinding Lights", "The Weeknd", Some(201.0));
        assert_eq!(url.as_deref(), Some("https://is1.example/weeknd/600x600bb.jpg"));
    }

    #[test]
    fn never_takes_the_cover_of_another_song() {
        assert_eq!(best_artwork(&songs(REPLY), "Starboy", "The Weeknd", Some(230.0)), None);
        assert_eq!(best_artwork(&songs(r#"{"resultCount":0,"results":[]}"#), "Blinding Lights", "The Weeknd", None), None);
    }

    #[test]
    fn ignores_results_without_artwork() {
        let json = r#"{"results":[{"trackName":"Blinding Lights","artistName":"The Weeknd","trackTimeMillis":200040}]}"#;
        assert_eq!(best_artwork(&songs(json), "Blinding Lights", "The Weeknd", Some(200.0)), None);
    }

    #[test]
    fn deezer_results_go_through_the_same_matching() {
        let json = r#"{"data":[
            {"title":"Don't","duration":200,"artist":{"name":"Bryson Tiller"},"album":{"cover_big":"https://cdn.example/dont/500x500.jpg"}},
            {"title":"The Chipmunk Song","duration":147,"artist":{"name":"Bryson Tiller"},"album":{"cover_big":"https://cdn.example/other/500x500.jpg"}}
        ]}"#;
        let reply: DeezerReply = serde_json::from_str(json).expect("réponse de Deezer");
        let songs: Vec<Song> = reply.data.iter().map(Song::from).collect();
        assert_eq!(best_artwork(&songs, "Don't", "Bryson Tiller", Some(199.0)).as_deref(), Some("https://cdn.example/dont/500x500.jpg"));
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
        let art = album_art("Blinding Lights", "The Weeknd", Some(200.0)).expect("pochette trouvée");
        println!("pochette : {} octets", art.len());
        assert!(art.len() > 10_000);
    }
}
