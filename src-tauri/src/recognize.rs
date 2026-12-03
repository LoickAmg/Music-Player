//! Reconnaissance d'un son (#26) : un extrait audio (micro ou fichier) est envoyé à l'API AudD,
//! qui renvoie le morceau trouvé. La clé d'API est celle de l'utilisateur (réglages) ; l'extrait
//! n'est ni gardé ni envoyé ailleurs que chez AudD.

use serde::Serialize;
use serde_json::Value;
use std::io::Read;
use std::time::Duration;

const AUDD_URL: &str = "https://api.audd.io/";
/// AudD refuse les envois de plus de 10 Mo : un extrait de quelques secondes suffit.
const MAX_BYTES: usize = 10 * 1024 * 1024;

#[derive(Serialize, Debug, PartialEq)]
pub struct Recognized {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub release_date: Option<String>,
    pub link: Option<String>,
}

/// Cherche le morceau de l'extrait. `Ok(None)` : l'extrait a été écouté mais rien ne correspond.
pub fn recognize(audio: &[u8], token: &str) -> Result<Option<Recognized>, String> {
    if token.trim().is_empty() {
        return Err("Clé d'API AudD manquante : ajoute-la dans le champ prévu (audd.io).".into());
    }
    if audio.is_empty() || audio.len() > MAX_BYTES {
        return Err("L'extrait doit faire moins de 10 Mo et ne pas être vide.".into());
    }
    let boundary = "----musicplayer-recognize";
    let mut body = Vec::with_capacity(audio.len() + 512);
    body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"api_token\"\r\n\r\n{}\r\n", token.trim()).bytes());
    body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"extrait\"\r\nContent-Type: application/octet-stream\r\n\r\n").bytes());
    body.extend_from_slice(audio);
    body.extend(format!("\r\n--{boundary}--\r\n").bytes());

    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(30))).build().into();
    let mut response = agent
        .post(AUDD_URL)
        .header("Content-Type", &format!("multipart/form-data; boundary={boundary}"))
        .send(&body[..])
        .map_err(|error| format!("AudD injoignable : {error}. Vérifie ta connexion, puis réessaie."))?;
    let mut text = String::new();
    response
        .body_mut()
        .as_reader()
        .take(1024 * 1024)
        .read_to_string(&mut text)
        .map_err(|error| format!("Réponse AudD illisible : {error}."))?;
    parse(&text)
}

fn parse(text: &str) -> Result<Option<Recognized>, String> {
    let json: Value = serde_json::from_str(text).map_err(|error| format!("Réponse AudD invalide : {error}."))?;
    if json["status"] != "success" {
        let message = json["error"]["error_message"].as_str().unwrap_or("erreur inconnue");
        return Err(format!("AudD a refusé la demande : {message}"));
    }
    let result = &json["result"];
    let (Some(title), Some(artist)) = (result["title"].as_str(), result["artist"].as_str()) else {
        return Ok(None);
    };
    let text = |key: &str| result[key].as_str().filter(|s| !s.is_empty()).map(str::to_owned);
    Ok(Some(Recognized {
        title: title.to_owned(),
        artist: artist.to_owned(),
        album: text("album"),
        release_date: text("release_date"),
        link: text("song_link").filter(|link| link.starts_with("https://")),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_found_song() {
        let found = parse(r#"{"status":"success","result":{"artist":"Lomepal","title":"Trop beau","album":"Jeannine","release_date":"2018-11-23","song_link":"https://lis.tn/x"}}"#)
            .unwrap()
            .unwrap();
        assert_eq!((found.title.as_str(), found.artist.as_str()), ("Trop beau", "Lomepal"));
        assert_eq!(found.album.as_deref(), Some("Jeannine"));
    }

    #[test]
    fn nothing_found_is_not_an_error() {
        assert_eq!(parse(r#"{"status":"success","result":null}"#), Ok(None));
    }

    #[test]
    fn api_error_is_reported_with_its_message() {
        let error = parse(r#"{"status":"error","error":{"error_code":900,"error_message":"Wrong API token"}}"#).unwrap_err();
        assert!(error.contains("Wrong API token"));
    }

    #[test]
    fn refuses_missing_key_and_empty_clip() {
        assert!(recognize(b"abc", " ").unwrap_err().contains("Clé"));
        assert!(recognize(b"", "token").is_err());
    }

    #[test]
    fn ignores_non_https_links() {
        let found = parse(r#"{"status":"success","result":{"artist":"a","title":"b","song_link":"http://x"}}"#).unwrap().unwrap();
        assert_eq!(found.link, None);
    }
}
