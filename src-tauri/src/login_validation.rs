//! Read-only authentication probe against the same contacts API the application uses.
//! No cache/session file is consulted, no redirect is followed, and response bodies are never logged.
use crate::login_flow::{Validation, Validator};
use std::time::Duration;

const CONTACTS_URL: &str = "https://api.weibo.com/webim/2/direct_messages/contacts.json?special_source=3&add_virtual_user=3,4&is_include_group=0&need_back=0,0&is_include_folder=1&count=1&source=209678993";
const MAX_RESPONSE_BYTES: usize = 1024 * 1024;

pub struct UpstreamValidator {
    client: reqwest::Client,
}

impl UpstreamValidator {
    pub fn new() -> Result<Self, String> {
        Self::with_timeout(Duration::from_secs(8))
    }

    fn with_timeout(timeout: Duration) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(timeout)
            .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36")
            .build()
            .map_err(|_| "validation_setup_failed".to_string())?;
        Ok(Self { client })
    }

    async fn probe(&self, url: &str, header: &str) -> Validation {
        let Ok(mut response) = self
            .client
            .get(url)
            .header(reqwest::header::COOKIE, header)
            .header(reqwest::header::REFERER, "https://api.weibo.com/chat")
            .header(reqwest::header::CACHE_CONTROL, "no-cache")
            .send()
            .await
        else {
            return Validation::Unavailable;
        };
        let status = response.status().as_u16();
        if status != 200 {
            return classify(status, None);
        }
        let mut body = Vec::new();
        loop {
            match response.chunk().await {
                Ok(Some(chunk)) if body.len() + chunk.len() <= MAX_RESPONSE_BYTES => {
                    body.extend_from_slice(&chunk)
                }
                Ok(None) => break,
                _ => return Validation::Unavailable,
            }
        }
        classify(status, serde_json::from_slice(&body).ok())
    }
}

impl Validator for UpstreamValidator {
    async fn validate(&self, header: &str) -> Validation {
        self.probe(CONTACTS_URL, header).await
    }
}

fn classify(status: u16, payload: Option<serde_json::Value>) -> Validation {
    if status == 401 || status == 403 || (300..400).contains(&status) {
        return Validation::Rejected;
    }
    if status != 200 {
        return Validation::Unavailable;
    }
    let Some(serde_json::Value::Object(record)) = payload else {
        return Validation::Unavailable;
    };
    if record.contains_key("error_code")
        || record.contains_key("error")
        || record.get("errno").is_some_and(|v| v != 0)
        || record
            .get("result")
            .is_some_and(|v| v == false || v == "false")
    {
        return Validation::Rejected;
    }
    if record.get("contacts").is_some_and(|value| value.is_array()) {
        Validation::Valid
    } else {
        Validation::Unavailable
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
    };

    #[test]
    fn requires_positive_contacts_shape_and_rejects_business_errors_first() {
        assert_eq!(
            classify(200, Some(json!({"contacts": []}))),
            Validation::Valid
        );
        for code in ["21315", "21327", "21332", "OTHER"] {
            assert_eq!(
                classify(200, Some(json!({"contacts": [], "error_code": code}))),
                Validation::Rejected
            );
        }
        for payload in [
            json!({}),
            json!({"ok":true}),
            json!({"contacts":null}),
            json!([]),
        ] {
            assert_eq!(classify(200, Some(payload)), Validation::Unavailable);
        }
        for payload in [
            json!({"contacts":[], "errno":1}),
            json!({"contacts":[], "result":false}),
        ] {
            assert_eq!(classify(200, Some(payload)), Validation::Rejected);
        }
        assert_eq!(classify(401, None), Validation::Rejected);
        assert_eq!(classify(403, None), Validation::Rejected);
        assert_eq!(classify(302, None), Validation::Rejected);
        assert_eq!(classify(503, None), Validation::Unavailable);
    }

    // Real HTTP requests exercise status, body parsing, credential transport and redirect policy.
    fn server(
        status: &str,
        body: &str,
        extra: &str,
        delay: Duration,
    ) -> (String, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/", listener.local_addr().unwrap());
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n{extra}\r\n{body}",
            body.len()
        );
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut request = Vec::new();
            let mut buffer = [0; 1024];
            while !request.windows(4).any(|part| part == b"\r\n\r\n") {
                let count = stream.read(&mut buffer).unwrap();
                if count == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..count]);
            }
            thread::sleep(delay);
            let _ = stream.write_all(response.as_bytes());
            String::from_utf8(request).unwrap()
        });
        (address, handle)
    }

    #[tokio::test]
    async fn http_probe_never_confuses_html_or_expired_credentials_with_success() {
        let validator = UpstreamValidator::new().unwrap();
        for (status, body, expected) in [
            ("200 OK", "{\"contacts\":[]}", Validation::Valid),
            ("200 OK", "{\"error_code\":21327}", Validation::Rejected),
            ("401 Unauthorized", "", Validation::Rejected),
            ("200 OK", "<html>Sign in</html>", Validation::Unavailable),
            ("503 Unavailable", "", Validation::Unavailable),
        ] {
            let (url, handle) = server(status, body, "", Duration::ZERO);
            assert_eq!(validator.probe(&url, "SUB=synthetic").await, expected);
            let request = handle.join().unwrap().to_lowercase();
            assert!(request.contains("cookie: sub=synthetic\r\n"));
            assert!(request.starts_with("get / http/1.1"));
        }
    }

    #[tokio::test]
    async fn redirects_never_receive_credentials_and_timeout_is_retryable() {
        let target = TcpListener::bind("127.0.0.1:0").unwrap();
        target.set_nonblocking(true).unwrap();
        let extra = format!("Location: http://{}/\r\n", target.local_addr().unwrap());
        let (url, handle) = server("302 Found", "", &extra, Duration::ZERO);
        let validator = UpstreamValidator::with_timeout(Duration::from_millis(100)).unwrap();
        assert_eq!(
            validator.probe(&url, "SUB=synthetic").await,
            Validation::Rejected
        );
        handle.join().unwrap();
        assert_eq!(
            target.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
        let (url, handle) = server(
            "200 OK",
            "{\"contacts\":[]}",
            "",
            Duration::from_millis(200),
        );
        assert_eq!(
            validator.probe(&url, "SUB=synthetic").await,
            Validation::Unavailable
        );
        handle.join().unwrap();
    }
}
