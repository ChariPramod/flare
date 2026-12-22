#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Format {
    pub content_type: &'static str,
    pub width: u32,
    pub height: u32,
}

fn array<const N: usize>(bytes: &[u8], at: usize) -> Option<[u8; N]> {
    bytes.get(at..at + N)?.try_into().ok()
}

fn big(bytes: &[u8], at: usize) -> Option<u32> {
    array(bytes, at).map(u16::from_be_bytes).map(u32::from)
}

fn little(bytes: &[u8], at: usize) -> Option<u32> {
    array(bytes, at).map(u16::from_le_bytes).map(u32::from)
}

fn png(bytes: &[u8]) -> Option<(u32, u32)> {
    bytes
        .strip_prefix(b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR")
        .and_then(|header| {
            Some((
                array(header, 0).map(u32::from_be_bytes)?,
                array(header, 4).map(u32::from_be_bytes)?,
            ))
        })
}

fn gif(bytes: &[u8]) -> Option<(u32, u32)> {
    if !bytes.starts_with(b"GIF87a") && !bytes.starts_with(b"GIF89a") {
        return None;
    }
    Some((little(bytes, 6)?, little(bytes, 8)?))
}

fn jpeg(bytes: &[u8]) -> Option<(u32, u32)> {
    if !bytes.starts_with(b"\xff\xd8\xff") {
        return None;
    }
    let mut at = 2;
    loop {
        if *bytes.get(at)? != 0xff {
            return None;
        }
        match *bytes.get(at + 1)? {
            0xff => at += 1,
            0x01 | 0xd0..=0xd7 => at += 2,
            0xd9 | 0xda => return None,
            0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf => {
                return Some((big(bytes, at + 7)?, big(bytes, at + 5)?));
            }
            _ => at += 2 + big(bytes, at + 2)? as usize,
        }
    }
}

fn webp(bytes: &[u8]) -> Option<(u32, u32)> {
    if !bytes.starts_with(b"RIFF") || bytes.get(8..12)? != b"WEBP" {
        return None;
    }
    let short = |at| {
        array::<3>(bytes, at).map(|[low, middle, high]| u32::from_le_bytes([low, middle, high, 0]))
    };
    match bytes.get(12..16)? {
        b"VP8 " if bytes.get(23..26)? == b"\x9d\x01\x2a" => {
            Some((little(bytes, 26)? & 0x3fff, little(bytes, 28)? & 0x3fff))
        }
        b"VP8L" if *bytes.get(20)? == 0x2f => {
            let sizes = array(bytes, 21).map(u32::from_le_bytes)?;
            Some(((sizes & 0x3fff) + 1, (sizes >> 14 & 0x3fff) + 1))
        }
        b"VP8X" => Some((short(24)? + 1, short(27)? + 1)),
        _ => None,
    }
}

type Reader = fn(&[u8]) -> Option<(u32, u32)>;

const FORMATS: [(&str, Reader); 4] = [
    ("image/png", png),
    ("image/jpeg", jpeg),
    ("image/gif", gif),
    ("image/webp", webp),
];

pub fn read(bytes: &[u8]) -> Option<Format> {
    FORMATS.into_iter().find_map(|(content_type, sizes)| {
        let (width, height) = sizes(bytes)?;
        let drawn =
            (1..=i32::MAX as u32).contains(&width) && (1..=i32::MAX as u32).contains(&height);
        drawn.then_some(Format {
            content_type,
            width,
            height,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sizes(bytes: &[u8]) -> Option<(&'static str, u32, u32)> {
        read(bytes).map(|format| (format.content_type, format.width, format.height))
    }

    #[test]
    fn the_type_and_the_sizes_come_from_the_bytes() {
        let png = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\x02\x58\0\0\0\xc8\x08\x06\0\0\0";
        assert_eq!(sizes(png), Some(("image/png", 600, 200)));
        assert_eq!(
            sizes(b"GIF89a\x58\x02\xc8\0\0\0\0"),
            Some(("image/gif", 600, 200))
        );
        let jpeg =
            b"\xff\xd8\xff\xe0\0\x04ab\xff\xff\xdb\0\x03x\xff\xc2\0\x11\x08\0\xc8\x02\x58\x03";
        assert_eq!(sizes(jpeg), Some(("image/jpeg", 600, 200)));
        let lossy = b"RIFF\0\0\0\0WEBPVP8 \0\0\0\0\0\0\0\x9d\x01\x2a\x58\x02\xc8\0";
        assert_eq!(sizes(lossy), Some(("image/webp", 600, 200)));
        let packed = (599_u32 | 199 << 14).to_le_bytes();
        let lossless = [b"RIFF\0\0\0\0WEBPVP8L\0\0\0\0\x2f".as_slice(), &packed].concat();
        assert_eq!(sizes(&lossless), Some(("image/webp", 600, 200)));
        let extended = b"RIFF\0\0\0\0WEBPVP8X\0\0\0\0\0\0\0\0\x57\x02\0\xc7\0\0";
        assert_eq!(sizes(extended), Some(("image/webp", 600, 200)));
    }

    #[test]
    fn anything_else_is_not_an_image() {
        for bytes in [
            b"".as_slice(),
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
            b"<html><script>alert(1)</script></html>",
            b"\x89PNG\r\n\x1a\n",
            b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\0\0\0\0\0\xc8",
            b"GIF89a\x01",
            b"\xff\xd8\xff\xd9",
            b"\xff\xd8\xff\xe0\xff\xff",
            b"RIFF\0\0\0\0WEBPVP8 ",
            b"RIFF\0\0\0\0WAVEfmt ",
        ] {
            assert_eq!(read(bytes), None, "{bytes:?}");
        }
    }
}
