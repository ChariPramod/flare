use flare_core::{ApiError, Result};
use flate2::read::GzDecoder;
use std::io::{Cursor, Read};
use zip::ZipArchive;

pub const MAX_UNPACKED: usize = 20 * 1024 * 1024;

fn damaged() -> ApiError {
    ApiError::validation("The report file is damaged and could not be unpacked.")
}

fn limited(source: impl Read, limit: usize) -> Result<Vec<u8>> {
    let mut content = Vec::new();
    source
        .take(limit as u64 + 1)
        .read_to_end(&mut content)
        .map_err(|_| damaged())?;
    if content.len() > limit {
        return Err(ApiError::validation(format!(
            "The unpacked report is larger than {} MB.",
            MAX_UNPACKED / (1024 * 1024)
        )));
    }
    Ok(content)
}

pub fn unpack(file: &[u8]) -> Result<Vec<u8>> {
    unpack_within(file, MAX_UNPACKED)
}

fn unpack_within(file: &[u8], limit: usize) -> Result<Vec<u8>> {
    if file.starts_with(&[0x1f, 0x8b]) {
        return limited(GzDecoder::new(file), limit);
    }
    if file.starts_with(b"PK") {
        let mut archive = ZipArchive::new(Cursor::new(file)).map_err(|_| damaged())?;
        if archive.len() != 1 {
            return Err(ApiError::validation(
                "A zipped report must hold exactly one file.",
            ));
        }
        return limited(archive.by_index(0).map_err(|_| damaged())?, limit);
    }
    limited(file, limit)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};
    use std::io::Write;
    use zip::{ZipWriter, write::SimpleFileOptions};

    fn gzip(content: &[u8]) -> Vec<u8> {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
        encoder.write_all(content).unwrap();
        encoder.finish().unwrap()
    }

    fn zipped(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, content) in files {
            writer
                .start_file(*name, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(content).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn plain_gzip_and_zip_files_are_read() {
        let report = b"<feedback/>".as_slice();
        for file in [report.to_vec(), gzip(report), zipped(&[("a.xml", report)])] {
            assert_eq!(unpack(&file).unwrap(), report);
        }
    }

    #[test]
    fn files_that_grow_too_large_are_refused_before_they_are_unpacked() {
        let zeros = vec![0; 1024 * 1024];
        for file in [gzip(&zeros), zipped(&[("a.xml", &zeros)]), zeros.clone()] {
            let error = unpack_within(&file, 100_000).unwrap_err();
            assert!(error.message.contains("larger than"), "{}", error.message);
        }
    }

    #[test]
    fn damaged_and_crowded_files_are_refused() {
        let cut = gzip(b"<feedback/>");
        assert!(unpack(&cut[..cut.len() - 9]).is_err());
        assert!(unpack(b"PK\x03\x04nothing").is_err());
        assert!(unpack(&zipped(&[("a.xml", b"a"), ("b.xml", b"b")])).is_err());
    }
}
