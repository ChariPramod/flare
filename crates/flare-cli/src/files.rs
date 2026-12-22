use anyhow::{Context, Result, ensure};
use flare_sdk::Response;
use rustix::fs::OFlags;
use serde_json::Value;
use std::{
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Read, Write, stdin},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};

pub const LARGEST_INPUT: u64 = 40 * 1024 * 1024;

fn bounded(source: impl Read, limit: u64, name: &str) -> Result<Vec<u8>> {
    let mut content = Vec::new();
    source
        .take(limit + 1)
        .read_to_end(&mut content)
        .with_context(|| format!("could not read {name}"))?;
    ensure!(
        content.len() as u64 <= limit,
        "{name} is larger than {} bytes",
        limit
    );
    Ok(content)
}

pub fn read(path: &Path, limit: u64) -> Result<Vec<u8>> {
    if path == Path::new("-") {
        return bounded(stdin().lock(), limit, "the input");
    }
    let name = path.display().to_string();
    let file = File::open(path).with_context(|| format!("could not read {name}"))?;
    bounded(file, limit, &name)
}

pub fn read_text(path: &Path) -> Result<String> {
    String::from_utf8(read(path, LARGEST_INPUT)?)
        .with_context(|| format!("{} is not UTF-8 text", path.display()))
}

pub fn read_json(path: &Path) -> Result<Value> {
    serde_json::from_slice(&read(path, LARGEST_INPUT)?)
        .with_context(|| format!("{} is not valid JSON", path.display()))
}

pub fn read_private(path: &Path, limit: u64) -> Result<Option<Vec<u8>>> {
    let name = path.display().to_string();
    let flags = (OFlags::NOFOLLOW | OFlags::NONBLOCK).bits();
    let opened = OpenOptions::new()
        .read(true)
        .custom_flags(flags.cast_signed())
        .open(path);
    let file = match opened {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) if fs::symlink_metadata(path).is_ok_and(|found| found.is_symlink()) => {
            anyhow::bail!("{name} is a link; replace it with a regular file")
        }
        Err(error) => return Err(error).with_context(|| format!("could not read {name}")),
    };
    let metadata = file.metadata()?;
    ensure!(metadata.is_file(), "{name} is not a regular file");
    ensure!(
        metadata.uid() == rustix::process::geteuid().as_raw(),
        "{name} belongs to another user"
    );
    ensure!(
        metadata.mode() & 0o077 == 0,
        "{name} can be read by other users; run `chmod 600 {name}`"
    );
    bounded(file, limit, &name).map(Some)
}

pub fn replace(path: &Path, content: &[u8], mode: u32) -> Result<()> {
    let name = path.file_name().context("a file name is needed")?;
    let staging = path.with_file_name(format!(
        ".{}.{}.tmp",
        name.to_string_lossy(),
        std::process::id()
    ));
    let written = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(&staging)
        .and_then(|mut file| {
            file.write_all(content)?;
            file.sync_all()
        })
        .and_then(|()| fs::rename(&staging, path));
    if let Err(error) = written {
        if error.kind() != ErrorKind::AlreadyExists {
            let _ = fs::remove_file(&staging);
        }
        return Err(error).with_context(|| format!("could not write {}", path.display()));
    }
    Ok(())
}

pub async fn download(mut response: Response, target: Option<&Path>) -> Result<u64> {
    let mut sink: Box<dyn Write> = match target {
        Some(path) => Box::new(
            OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .open(path)
                .with_context(|| format!("could not write {}", path.display()))?,
        ),
        None => Box::new(std::io::stdout()),
    };
    let mut size = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .context("the download stopped early")?
    {
        size += chunk.len() as u64;
        match sink.write_all(&chunk) {
            Err(error) if target.is_none() && error.kind() == ErrorKind::BrokenPipe => break,
            result => result.context("could not write the download")?,
        }
    }
    Ok(size)
}
