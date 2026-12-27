use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::MediaError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrphanedRecording {
    pub path: String,
    pub filename: String,
    pub size_bytes: u64,
    pub modified_epoch_secs: u64,
}

/// Manages the app-owned fragmented-MP4 staging directory for crash-safe recording & recovery.
pub struct StagingManager {
    dir: PathBuf,
}

impl StagingManager {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    pub fn default_dir() -> Result<Self, MediaError> {
        let base = dirs::cache_dir()
            .or_else(dirs::data_local_dir)
            .unwrap_or_else(std::env::temp_dir);
        let dir = base.join("LazyScreenRecorder").join("staging");
        fs::create_dir_all(&dir)?;
        Ok(Self { dir })
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn allocate_session_paths(&self, session_id: &str) -> Result<(PathBuf, PathBuf), MediaError> {
        fs::create_dir_all(&self.dir)?;
        let safe_id = lsr_core::sanitize_filename_stem(session_id);
        let video_path = self.dir.join(format!("rec_{safe_id}.mp4"));
        let audio_path = self.dir.join(format!("rec_{safe_id}_audio.m4a"));
        Ok((video_path, audio_path))
    }

    /// Find any non-empty staged `.mp4` recordings left behind by an unexpected crash/kill.
    pub fn list_orphaned_recordings(&self) -> Result<Vec<OrphanedRecording>, MediaError> {
        if !self.dir.exists() {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        for entry in fs::read_dir(&self.dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("mp4") {
                continue;
            }
            let meta = entry.metadata()?;
            if meta.len() < 1024 {
                continue;
            }
            let modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            out.push(OrphanedRecording {
                path: path.display().to_string(),
                filename: path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("recording.mp4")
                    .to_string(),
                size_bytes: meta.len(),
                modified_epoch_secs: modified,
            });
        }
        out.sort_by(|a, b| b.modified_epoch_secs.cmp(&a.modified_epoch_secs));
        Ok(out)
    }

    pub fn remove_staged_file(&self, path: &Path) -> Result<(), MediaError> {
        // Ensure we only ever delete inside our own staging directory
        let canon_dir = fs::canonicalize(&self.dir)?;
        let canon_file = fs::canonicalize(path)?;
        if !canon_file.starts_with(&canon_dir) {
            return Err(MediaError::Encoder(
                "Refusing to delete file outside staging directory".into(),
            ));
        }
        if canon_file.exists() {
            fs::remove_file(canon_file)?;
        }
        Ok(())
    }
}

/// Estimate minimum recommended free bytes for 10 minutes of recording at the given bitrate (Mbps).
pub fn estimated_bytes_for_10min(bitrate_mbps: u32) -> u64 {
    let bytes_per_sec = (bitrate_mbps.max(2) as u64) * 1_000_000 / 8;
    // 10 minutes + ~20% audio/container headroom
    bytes_per_sec * 600 * 12 / 10
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn staging_allocates_detects_orphans_and_guards_deletion() {
        let tmp = std::env::temp_dir().join(format!("lsr_staging_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let mgr = StagingManager::new(tmp.clone());

        let (vid, _aud) = mgr.allocate_session_paths("test-01").unwrap();
        fs::write(&vid, vec![0u8; 4096]).unwrap();

        let orphans = mgr.list_orphaned_recordings().unwrap();
        assert_eq!(orphans.len(), 1);
        assert_eq!(orphans[0].filename, "rec_test-01.mp4");

        // Deleting outside staging must fail
        let outside = std::env::temp_dir().join("lsr_outside_guard_test.txt");
        fs::write(&outside, b"safe").unwrap();
        assert!(mgr.remove_staged_file(&outside).is_err());
        let _ = fs::remove_file(&outside);

        // Deleting inside staging succeeds
        mgr.remove_staged_file(&vid).unwrap();
        assert!(mgr.list_orphaned_recordings().unwrap().is_empty());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn ten_minute_disk_estimate_is_reasonable() {
        // 12 Mbps * 600s / 8 = 900 MB + 20% = 1.08 GB
        let bytes = estimated_bytes_for_10min(12);
        assert!(bytes > 1_000_000_000 && bytes < 1_200_000_000);
    }
}
