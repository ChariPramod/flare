use std::collections::VecDeque;

#[derive(Debug, PartialEq, Eq)]
pub struct Message {
    pub id: Option<String>,
    pub event: Option<String>,
    pub data: String,
}

#[derive(Default)]
pub struct Parser {
    buffer: Vec<u8>,
    id: Option<String>,
    event: Option<String>,
    data: Option<String>,
    ready: VecDeque<Message>,
}

impl Parser {
    pub fn push(&mut self, chunk: &[u8]) {
        self.buffer.extend_from_slice(chunk);
        while let Some(end) = self.buffer.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.buffer.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line);
            self.line(line.trim_end_matches(['\r', '\n']));
        }
    }

    pub fn pop(&mut self) -> Option<Message> {
        self.ready.pop_front()
    }

    fn line(&mut self, line: &str) {
        if line.is_empty() {
            let event = self.event.take();
            if let Some(data) = self.data.take() {
                self.ready.push_back(Message {
                    id: self.id.clone(),
                    event,
                    data,
                });
            }
            return;
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "id" => self.id = Some(value.to_owned()),
            "event" => self.event = Some(value.to_owned()),
            "data" => match &mut self.data {
                Some(data) => {
                    data.push('\n');
                    data.push_str(value);
                }
                None => self.data = Some(value.to_owned()),
            },
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_survive_any_chunking() {
        let stream = ": hello\n\nid: 7\nevent: email.sent\ndata: {\"a\":\ndata: \"é\"}\n\n:ping\n\ndata: x\r\n\r\n";
        for size in [1, 3, 200] {
            let mut parser = Parser::default();
            for chunk in stream.as_bytes().chunks(size) {
                parser.push(chunk);
            }
            let first = parser.pop().unwrap();
            assert_eq!(first.id.as_deref(), Some("7"));
            assert_eq!(first.event.as_deref(), Some("email.sent"));
            assert_eq!(first.data, "{\"a\":\n\"é\"}");
            let second = parser.pop().unwrap();
            assert_eq!(second.event, None);
            assert_eq!(second.data, "x");
            assert_eq!(parser.pop(), None);
        }
    }
}
