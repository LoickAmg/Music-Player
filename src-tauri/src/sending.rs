//! Envois par code en cours, gardés sur le disque pour être repris (retour du 05/12 : l'appli
//! fermée par Android au milieu d'un envoi, tout était perdu et le code ne servait plus).
//!
//! Un fichier par envoi dans `<données>/envois/` : code, morceaux, partie suivante. Le code est
//! gardé (dossier privé de l'appli) puisqu'il faut le même pour que le destinataire reprenne là
//! où il en était ; il n'a plus de sens au-delà de la durée d'une salle du relais (12 h).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Au-delà, la salle du relais est refermée : l'envoi ne peut plus être repris.
pub const MAX_AGE: Duration = Duration::from_secs(12 * 60 * 60);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SavedSend {
    pub id: String,
    pub code: String,
    pub name: String,
    #[serde(default)]
    pub theme: Option<String>,
    pub track_ids: Vec<String>,
    /// Prochaine partie à envoyer.
    pub next: usize,
    pub parts: usize,
    /// À qui (nom du proche), quand l'envoi part d'une discussion.
    #[serde(default)]
    pub who: Option<String>,
    pub at: u64,
}

/// Ce que l'interface montre d'un envoi interrompu (sans les morceaux).
#[derive(Debug, Clone, Serialize)]
pub struct SavedSendInfo {
    pub id: String,
    pub code: String,
    pub name: String,
    pub next: usize,
    pub parts: usize,
    pub tracks: usize,
    pub who: Option<String>,
    pub at: u64,
}

/// Envois en cours dans cette exécution de l'appli : pas proposés à la reprise.
static RUNNING: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join("envois")
}

fn file(data_dir: &Path, id: &str) -> PathBuf {
    let safe: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    dir(data_dir).join(format!("{safe}.json"))
}

pub fn save(data_dir: &Path, send: &SavedSend) {
    let _ = std::fs::create_dir_all(dir(data_dir));
    if let Ok(text) = serde_json::to_string(send) {
        let _ = std::fs::write(file(data_dir, &send.id), text);
    }
}

pub fn load(data_dir: &Path, id: &str) -> Option<SavedSend> {
    serde_json::from_str(&std::fs::read_to_string(file(data_dir, id)).ok()?).ok()
}

pub fn forget(data_dir: &Path, id: &str) {
    let _ = std::fs::remove_file(file(data_dir, id));
}

pub fn mark_running(id: &str, running: bool) {
    if let Ok(mut list) = RUNNING.lock() {
        list.retain(|x| x != id);
        if running {
            list.push(id.to_string());
        }
    }
}

fn is_running(id: &str) -> bool {
    RUNNING.lock().map(|l| l.iter().any(|x| x == id)).unwrap_or(false)
}

/// Envois interrompus qu'on peut encore reprendre (les trop vieux sont effacés).
pub fn pending(data_dir: &Path) -> Vec<SavedSendInfo> {
    let Ok(entries) = std::fs::read_dir(dir(data_dir)) else {
        return Vec::new();
    };
    let mut list: Vec<SavedSendInfo> = entries
        .flatten()
        .filter_map(|e| serde_json::from_str::<SavedSend>(&std::fs::read_to_string(e.path()).ok()?).ok().map(|s| (e.path(), s)))
        .filter_map(|(path, s)| {
            if now().saturating_sub(s.at) >= MAX_AGE.as_secs() || s.next >= s.parts {
                let _ = std::fs::remove_file(path);
                return None;
            }
            (!is_running(&s.id)).then(|| SavedSendInfo {
                id: s.id.clone(),
                code: s.code.clone(),
                name: s.name.clone(),
                next: s.next,
                parts: s.parts,
                tracks: s.track_ids.len(),
                who: s.who.clone(),
                at: s.at,
            })
        })
        .collect();
    list.sort_by_key(|s| std::cmp::Reverse(s.at));
    list
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(id: &str, next: usize, at: u64) -> SavedSend {
        SavedSend { id: id.into(), code: "4821-soleil-guitare".into(), name: "Exutoire".into(), theme: None, track_ids: vec!["a".into(), "b".into()], next, parts: 3, who: None, at }
    }

    #[test]
    fn un_envoi_interrompu_se_retrouve_puis_s_oublie() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), &sample("e1", 1, now()));
        assert_eq!(load(dir.path(), "e1"), Some(sample("e1", 1, load(dir.path(), "e1").unwrap().at)));
        let list = pending(dir.path());
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].next, list[0].parts, list[0].tracks), (1, 3, 2));
        // En cours dans cette exécution : pas proposé à la reprise.
        mark_running("e1", true);
        assert!(pending(dir.path()).is_empty());
        mark_running("e1", false);
        forget(dir.path(), "e1");
        assert!(pending(dir.path()).is_empty());
    }

    #[test]
    fn trop_vieux_ou_fini_il_disparait() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), &sample("vieux", 1, now() - MAX_AGE.as_secs() - 1));
        save(dir.path(), &sample("fini", 3, now()));
        assert!(pending(dir.path()).is_empty());
        assert!(load(dir.path(), "vieux").is_none());
    }
}
