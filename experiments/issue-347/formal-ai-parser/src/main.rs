use links_notation::{parse_lino_to_links, LiNo};
use std::collections::HashMap;

fn property(links: &HashMap<String, (String, String)>, root: &str, name: &str) -> String {
    let (kind, mut entry) = links[root].clone();
    assert!(kind == "agent.value.object", "expected an object");
    let key = format!("\"{name}\"");
    for _ in 0..links.len() {
        if entry == "agent.end" {
            break;
        }
        let (property, next) = &links[&entry];
        let (candidate, value) = &links[property];
        if candidate == &key {
            return value.clone();
        }
        entry = next.clone();
    }
    panic!("missing schema property");
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "js/src/tool/catalogue.lino".to_string());
    let document = std::fs::read_to_string(path)?;
    let mut links = HashMap::new();
    for link in parse_lino_to_links(&document).map_err(|_| "invalid catalogue notation")? {
        let LiNo::Link {
            id: Some(id),
            values,
        } = link
        else {
            panic!("expected a named duplet");
        };
        let [LiNo::Ref(source), LiNo::Ref(target)] = values.as_slice() else {
            panic!("expected two reference atoms");
        };
        assert!(links.insert(id, (source.clone(), target.clone())).is_none());
    }
    let members = links
        .values()
        .filter(|(source, target)| source == "agent.tools" && links[target].0 == "agent.tool")
        .count();
    assert_eq!(members, 17);
    let task = &links["agent.tool.task.member"].1;
    let (owner, schema) = &links[&format!("{task}.parameters-link")];
    assert!(owner == task, "unexpected tool schema owner");
    let properties = property(&links, schema, "properties");
    let session_property = property(&links, &properties, "session_id");
    let kind = property(&links, &session_property, "type");
    assert!(
        links[&kind] == ("agent.value.string".into(), "\"string\"".into()),
        "expected the task session parameter to be a string"
    );
    let (kind, first_required) = &links[&property(&links, schema, "required")];
    assert!(
        kind == "agent.value.array",
        "expected a required-field array"
    );
    let (description, _) = &links[first_required];
    assert!(
        links[description].1 == "\"description\"",
        "expected a required task description"
    );
    println!(
        "Parsed {} duplets for {members} tools and resolved the task schema.",
        links.len()
    );
    Ok(())
}
