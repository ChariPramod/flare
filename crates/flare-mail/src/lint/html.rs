use lol_html::{RewriteStrSettings, element, html_content::TextType, rewrite_str, text};
use std::{cell::RefCell, collections::BTreeSet};

#[derive(Debug, Default)]
pub struct Link {
    pub href: String,
    pub text: String,
}

#[derive(Debug, Default)]
pub struct Page {
    pub links: Vec<Link>,
    pub images: usize,
    pub images_without_alt: usize,
    pub has_embedded_image: bool,
    pub active_elements: BTreeSet<String>,
    pub text_length: usize,
    pub hidden_length: usize,
    pub has_preheader: bool,
}

const HIDDEN: &str = r#"[style*="display:none" i], [style*="display: none" i]"#;
const PREHEADER: &str = r#"[style*="display:none" i], [style*="display: none" i], [class*="preheader" i], [id*="preheader" i], [class*="preview" i], [id*="preview" i]"#;
const ACTIVE: &str = "script, iframe, form, object, embed, applet, input, button, video, audio";

fn plain(chunk: &str) -> String {
    chunk
        .replace("&nbsp;", " ")
        .replace("&zwnj;", "")
        .replace("&amp;", "&")
}

fn visible_length(chunk: &str) -> usize {
    plain(chunk)
        .chars()
        .filter(|character| character.is_alphanumeric())
        .count()
}

pub fn read(html: &str) -> Page {
    let page = RefCell::new(Page::default());
    let handlers = vec![
        element!("a[href]", |anchor| {
            let href = anchor.get_attribute("href").unwrap_or_default();
            page.borrow_mut().links.push(Link {
                href: plain(href.trim()),
                text: String::new(),
            });
            Ok(())
        }),
        text!("a[href]", |chunk| {
            if let Some(link) = page.borrow_mut().links.last_mut() {
                link.text.push_str(&plain(chunk.as_str()));
            }
            Ok(())
        }),
        element!("img", |image| {
            let mut page = page.borrow_mut();
            page.images += 1;
            if image.get_attribute("alt").is_none() {
                page.images_without_alt += 1;
            }
            let source = image.get_attribute("src").unwrap_or_default();
            if source
                .trim_start()
                .to_ascii_lowercase()
                .starts_with("data:")
            {
                page.has_embedded_image = true;
            }
            Ok(())
        }),
        element!(ACTIVE, |found| {
            page.borrow_mut().active_elements.insert(found.tag_name());
            Ok(())
        }),
        text!("*", |chunk| {
            if matches!(chunk.text_type(), TextType::Data) {
                page.borrow_mut().text_length += visible_length(chunk.as_str());
            }
            Ok(())
        }),
        text!(HIDDEN, |chunk| {
            if matches!(chunk.text_type(), TextType::Data) {
                page.borrow_mut().hidden_length += visible_length(chunk.as_str());
            }
            Ok(())
        }),
        text!(PREHEADER, |chunk| {
            if visible_length(chunk.as_str()) > 0 {
                page.borrow_mut().has_preheader = true;
            }
            Ok(())
        }),
    ];
    let settings = RewriteStrSettings {
        element_content_handlers: handlers,
        strict: false,
        ..RewriteStrSettings::new()
    };
    let _ = rewrite_str(html, settings);
    page.into_inner()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn structure_is_read_without_counting_styles_or_scripts() {
        let page = read(
            r#"<html><head><title>Title</title><style>.a{color:red}</style></head><body>
            <div style="Display: none">Peek</div><p>Hello <b>you</b></p>
            <a href="https://example.com/?a=1&amp;b=2">Go <i>there</i></a>
            <img src="data:image/png;base64,AA"><img src="x.png" alt="">
            <script>var hidden = 1;</script></body></html>"#,
        );
        assert_eq!(page.links[0].href, "https://example.com/?a=1&b=2");
        assert_eq!(page.links[0].text, "Go there");
        assert_eq!((page.images, page.images_without_alt), (2, 1));
        assert!(page.has_embedded_image);
        assert_eq!(page.hidden_length, 4);
        assert_eq!(page.text_length, 4 + 5 + 3 + 2 + 5);
        assert!(page.has_preheader);
        assert!(page.active_elements.contains("script"));
    }
}
