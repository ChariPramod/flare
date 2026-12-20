#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    LineStart { clean: bool },
    Dot { clean: bool },
    DotReturn { clean: bool },
    Text,
    Return,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Progress {
    NeedMore,
    Finished,
    Smuggled,
}

pub struct Decoder {
    state: State,
    limit: usize,
    received: usize,
    message: Vec<u8>,
}

impl Decoder {
    pub fn new(limit: usize) -> Self {
        Self {
            state: State::LineStart { clean: true },
            limit,
            received: 0,
            message: Vec::new(),
        }
    }

    pub fn oversized(&self) -> bool {
        self.received > self.limit
    }

    pub fn received(&self) -> usize {
        self.received
    }

    pub fn into_message(self) -> Vec<u8> {
        self.message
    }

    fn emit(&mut self, bytes: &[u8]) {
        self.received += bytes.len();
        if self.oversized() {
            self.message = Vec::new();
        } else {
            self.message.extend_from_slice(bytes);
        }
    }

    pub fn feed(&mut self, input: &[u8]) -> (usize, Progress) {
        let mut index = 0;
        while index < input.len() {
            let byte = input[index];
            self.state = match (self.state, byte) {
                (State::DotReturn { clean: true }, b'\n') => {
                    return (index + 1, Progress::Finished);
                }
                (State::Dot { .. }, b'\n') | (State::DotReturn { .. }, _) => {
                    return (index + 1, Progress::Smuggled);
                }
                (State::Dot { clean }, b'\r') => State::DotReturn { clean },
                (State::LineStart { clean }, b'.') => State::Dot { clean },
                (State::Return, b'\n') => {
                    self.emit(b"\r\n");
                    State::LineStart { clean: true }
                }
                (State::Return, _) => {
                    self.emit(b"\r\n");
                    self.state = State::LineStart { clean: false };
                    continue;
                }
                (_, b'\r') => State::Return,
                (_, b'\n') => {
                    self.emit(b"\r\n");
                    State::LineStart { clean: false }
                }
                _ => {
                    let rest = &input[index..];
                    let length = rest
                        .iter()
                        .position(|byte| matches!(byte, b'\r' | b'\n'))
                        .unwrap_or(rest.len());
                    self.emit(&rest[..length]);
                    index += length;
                    self.state = State::Text;
                    continue;
                }
            };
            index += 1;
        }
        (index, Progress::NeedMore)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode(input: &[u8], step: usize) -> (Progress, Vec<u8>, usize) {
        let mut decoder = Decoder::new(1000);
        let mut used = 0;
        for chunk in input.chunks(step) {
            let (count, progress) = decoder.feed(chunk);
            used += count;
            if progress != Progress::NeedMore {
                return (progress, decoder.into_message(), used);
            }
        }
        (Progress::NeedMore, decoder.into_message(), used)
    }

    #[test]
    fn only_a_clean_dot_line_ends_the_message() {
        for step in [1, 2, 3, 1000] {
            let (progress, message, used) = decode(b"Hi\r\n..dot\r\n.\r\nQUIT\r\n", step);
            assert_eq!(progress, Progress::Finished);
            assert_eq!(message, b"Hi\r\n.dot\r\n");
            assert_eq!(used, 14);
            assert_eq!(decode(b".\r\n", step).0, Progress::Finished);
            assert_eq!(decode(b"a\r\n.\r", step).0, Progress::NeedMore);
        }
    }

    #[test]
    fn every_smuggling_variant_is_refused() {
        for input in [
            &b"a\n.\n"[..],
            b"a\n.\r\n",
            b"a\r\n.\n",
            b"a\r.\r\n",
            b"a\r.\rb",
            b"a\r\n.\rb",
            b"a\r\r\n\n.\r\n",
        ] {
            for step in [1, 2, 1000] {
                assert_eq!(decode(input, step).0, Progress::Smuggled, "{input:?}");
            }
        }
    }

    #[test]
    fn stray_line_endings_are_normalised_and_size_is_bounded() {
        let (_, message, _) = decode(b"a\nb\rc\r\n\r\n\n.\x00d\r\n.\r\n", 1);
        assert_eq!(message, b"a\r\nb\r\nc\r\n\r\n\r\n\x00d\r\n");
        let mut decoder = Decoder::new(4);
        decoder.feed(b"abcdefgh\r\n");
        assert!(decoder.oversized());
        assert_eq!(decoder.received(), 10);
        assert!(decoder.into_message().is_empty());
    }
}
