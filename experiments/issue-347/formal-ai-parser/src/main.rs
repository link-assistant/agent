use links_notation::{parse_lino_to_links, LiNo};
use std::collections::HashMap;

fn property(links: &HashMap<String, (String, String)>, root: &str, name: &str) -> String {
    let (kind, mut entry) = links[root].clone();
    assert_eq!(kind, "agent.value.object");
    let key = format!("\"{name}\"");
    while entry != "agent.end" {
        let (property, next) = &links[&entry];
        let (candidate, value) = &links[property];
        if candidate == &key {
            return value.clone();
        }
        entry = next.clone();
    }
    panic!("missing property {name} in {root}");
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "js/src/tool/catalogue.lino".to_string());
    let document = std::fs::read_to_string(path)?;
    let mut links = HashMap::new();
    for link in parse_lino_to_links(&document)? {
        let LiNo::Link {
            id: Some(id),
            values,
        } = link
        else {
            panic!("expected a named duplet: {link:?}");
        };
        let [LiNo::Ref(source), LiNo::Ref(target)] = values.as_slice() else {
            panic!("expected two reference atoms in {id}: {values:?}");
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
    assert_eq!(owner, task);
    let properties = property(&links, schema, "properties");
    let session_id = property(&links, &properties, "session_id");
    let kind = property(&links, &session_id, "type");
    assert_eq!(
        links[&kind],
        ("agent.value.string".into(), "\"string\"".into())
    );
    let (kind, first_required) = &links[&property(&links, schema, "required")];
    assert_eq!(kind, "agent.value.array");
    let (description, _) = &links[first_required];
    assert_eq!(links[description].1, "\"description\"");
    println!(
        "Parsed {} duplets for {members} tools and resolved the task schema.",
        links.len()
    );
    Ok(())
}
