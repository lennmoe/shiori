use std::sync::LazyLock;

use serde::Serialize;
use serde_json::Value;

const FILES: [(&str, &str); 14] = [
    ("en", include_str!("../../ui/locales/en.json")),
    ("fr", include_str!("../../ui/locales/fr.json")),
    ("ja", include_str!("../../ui/locales/ja.json")),
    ("pt", include_str!("../../ui/locales/pt.json")),
    ("ru", include_str!("../../ui/locales/ru.json")),
    ("es", include_str!("../../ui/locales/es.json")),
    ("vi", include_str!("../../ui/locales/vi.json")),
    ("ko", include_str!("../../ui/locales/ko.json")),
    ("id", include_str!("../../ui/locales/id.json")),
    ("de", include_str!("../../ui/locales/de.json")),
    ("tr", include_str!("../../ui/locales/tr.json")),
    ("zh-TW", include_str!("../../ui/locales/zh-TW.json")),
    ("zh-HK", include_str!("../../ui/locales/zh-HK.json")),
    ("zh-CN", include_str!("../../ui/locales/zh-CN.json")),
];

static LANGUAGES: LazyLock<Vec<(&'static str, Value)>> = LazyLock::new(|| {
    FILES
        .iter()
        .map(|(code, text)| (*code, serde_json::from_str(text).expect("language file")))
        .collect()
});

pub fn data(code: &str) -> &'static Value {
    let languages: &'static Vec<(&'static str, Value)> = &LANGUAGES;
    languages
        .iter()
        .find(|(c, _)| *c == code)
        .map_or(&languages[0].1, |(_, value)| value)
}

fn system_language() -> &'static str {
    language_for(&crate::platform::system_locale())
}

fn language_for(locale: &str) -> &'static str {
    let locale = locale.to_lowercase();
    FILES
        .iter()
        .map(|(code, _)| *code)
        .find(|code| {
            locale
                .strip_prefix(&code.to_ascii_lowercase())
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('-'))
        })
        .unwrap_or("en")
}

pub fn resolve(setting: &str) -> &'static str {
    FILES
        .iter()
        .map(|(code, _)| *code)
        .find(|code| *code == setting)
        .unwrap_or_else(system_language)
}

pub fn tr(text: &'static str, language: &str) -> &'static str {
    data(language)["app"]
        .get(text)
        .and_then(Value::as_str)
        .unwrap_or(text)
}

#[derive(Serialize)]
pub struct Language {
    code: &'static str,
    name: &'static str,
    flag: &'static str,
}

pub fn codes() -> impl Iterator<Item = &'static str> {
    FILES.iter().map(|(code, _)| *code)
}

pub fn list() -> Vec<Language> {
    FILES
        .iter()
        .map(|(code, _)| {
            let data = data(code);
            Language {
                code,
                name: data["name"].as_str().unwrap_or(code),
                flag: data["flag"].as_str().unwrap_or(""),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_language_file_is_complete() {
        for (code, _) in FILES {
            let data = data(code);
            assert!(data["name"].is_string() && data["flag"].is_string(), "{code}: name/flag");
            assert!(data["ui"].is_object() && data["app"].is_object(), "{code}: ui/app");
            if code != "en" {
                for key in ["Reading", "Total read: {}", "Today: {}", "{h}h {mm}m", "View on VNDB", "Hide this mascot"] {
                    assert!(data["app"][key].is_string(), "{code}: app {key}");
                }
            }
        }
        assert_eq!(resolve("fr"), "fr");
        assert_eq!(tr("Reading", "en"), "Reading");
    }

    #[test]
    fn windows_locales_match_whole_language_codes() {
        assert_eq!(language_for("ko-KR"), "ko");
        assert_eq!(language_for("id-ID"), "id");
        assert_eq!(language_for("de-DE"), "de");
        assert_eq!(language_for("tr-TR"), "tr");
        assert_eq!(language_for("ja-JP"), "ja");
        assert_eq!(language_for("pt-BR"), "pt");
        assert_eq!(language_for("zh-TW"), "zh-TW");
        assert_eq!(language_for("fr"), "fr");
        assert_eq!(language_for("kok-IN"), "en");
        assert_eq!(language_for("it-IT"), "en");
    }

    #[test]
    fn english_has_every_string_to_translate() {
        let english = data("en");
        for (code, _) in FILES {
            for section in ["app", "ui"] {
                for key in data(code)[section].as_object().unwrap().keys() {
                    assert!(english[section][key].is_string(), "en.json {section} is missing {key:?} (from {code})");
                }
            }
        }
    }
}
