use a2lfile::{GenericIfData, IfData};
use napi_derive::napi;
use serde_json::{Map, Value};

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lXcpEvent {
    pub channel: u32,
    pub name: String,
    pub short_name: Option<String>,
    pub time_cycle: Option<u32>,
    pub time_unit: Option<u32>,
    pub priority: Option<u32>,
    pub max_daq_list: Option<u32>,
    pub daq_event_type: Option<String>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lXcpCanInfo {
    pub can_id_master: Option<u32>,
    pub can_id_slave: Option<u32>,
    pub baudrate: Option<u32>,
    pub can_fd: Option<bool>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lXcpEthInfo {
    pub transport: String,
    pub ip: Option<String>,
    pub port: Option<u32>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lXcpIfData {
    pub can: Option<A2lXcpCanInfo>,
    pub udp: Option<A2lXcpEthInfo>,
    pub tcp: Option<A2lXcpEthInfo>,
    pub events: Vec<A2lXcpEvent>,
    pub raw: Vec<Value>,
}

pub fn generic_ifdata_to_json(data: &GenericIfData) -> Value {
    match data {
        GenericIfData::None => Value::Null,
        GenericIfData::Char(_, (v, _)) => Value::from(*v),
        GenericIfData::Int(_, (v, _)) => Value::from(*v),
        GenericIfData::Long(_, (v, _)) => Value::from(*v),
        GenericIfData::Int64(_, (v, _)) => Value::from(*v),
        GenericIfData::UChar(_, (v, _)) => Value::from(*v),
        GenericIfData::UInt(_, (v, _)) => Value::from(*v),
        GenericIfData::ULong(_, (v, _)) => Value::from(*v),
        GenericIfData::UInt64(_, (v, _)) => Value::from(*v),
        GenericIfData::Float(_, v) => Value::from(*v as f64),
        GenericIfData::Double(_, v) => Value::from(*v),
        GenericIfData::String(_, s) => Value::from(s.clone()),
        GenericIfData::EnumItem(_, s) => Value::from(s.clone()),
        GenericIfData::Array(items) | GenericIfData::Sequence(items) => {
            Value::Array(items.iter().map(generic_ifdata_to_json).collect())
        }
        GenericIfData::Struct(_, _, items) => {
            Value::Array(items.iter().map(generic_ifdata_to_json).collect())
        }
        GenericIfData::Block { items, .. } => {
            Value::Array(items.iter().map(generic_ifdata_to_json).collect())
        }
        GenericIfData::TaggedStruct(map) | GenericIfData::TaggedUnion(map) => {
            let mut obj = Map::new();
            for (tag, tagged_items) in map {
                if tagged_items.len() == 1 {
                    obj.insert(tag.clone(), generic_ifdata_to_json(&tagged_items[0].data));
                } else {
                    let arr: Vec<Value> = tagged_items
                        .iter()
                        .map(|item| generic_ifdata_to_json(&item.data))
                        .collect();
                    obj.insert(tag.clone(), Value::Array(arr));
                }
            }
            Value::Object(obj)
        }
    }
}

fn as_u32(val: &GenericIfData) -> Option<u32> {
    match val {
        GenericIfData::UChar(_, (v, _)) => Some(*v as u32),
        GenericIfData::UInt(_, (v, _)) => Some(*v as u32),
        GenericIfData::ULong(_, (v, _)) => Some(*v),
        GenericIfData::UInt64(_, (v, _)) => u32::try_from(*v).ok(),
        GenericIfData::Char(_, (v, _)) if *v >= 0 => Some(*v as u32),
        GenericIfData::Int(_, (v, _)) if *v >= 0 => Some(*v as u32),
        GenericIfData::Long(_, (v, _)) if *v >= 0 => Some(*v as u32),
        GenericIfData::Int64(_, (v, _)) if *v >= 0 => u32::try_from(*v).ok(),
        _ => None,
    }
}

fn as_string(val: &GenericIfData) -> Option<String> {
    match val {
        GenericIfData::String(_, s) | GenericIfData::EnumItem(_, s) => Some(s.clone()),
        GenericIfData::Array(items) => {
            let mut bytes = Vec::with_capacity(items.len());
            for item in items {
                match item {
                    GenericIfData::Char(_, (c, _)) => {
                        if *c == 0 {
                            break;
                        }
                        bytes.push(*c as u8);
                    }
                    GenericIfData::UChar(_, (c, _)) => {
                        if *c == 0 {
                            break;
                        }
                        bytes.push(*c);
                    }
                    _ => return None,
                }
            }
            Some(String::from_utf8_lossy(&bytes).into_owned())
        }
        _ => None,
    }
}

fn first_u32(val: &GenericIfData) -> Option<u32> {
    if let Some(n) = as_u32(val) {
        return Some(n);
    }
    match val {
        GenericIfData::Sequence(items)
        | GenericIfData::Struct(_, _, items)
        | GenericIfData::Array(items)
        | GenericIfData::Block { items, .. } => items.iter().find_map(first_u32),
        _ => None,
    }
}

fn first_string(val: &GenericIfData) -> Option<String> {
    if let Some(s) = as_string(val) {
        return Some(s);
    }
    match val {
        GenericIfData::Sequence(items)
        | GenericIfData::Struct(_, _, items)
        | GenericIfData::Block { items, .. } => items.iter().find_map(first_string),
        _ => None,
    }
}

fn flatten_scalars<'a>(val: &'a GenericIfData, out: &mut Vec<&'a GenericIfData>) {
    match val {
        GenericIfData::Sequence(items)
        | GenericIfData::Struct(_, _, items)
        | GenericIfData::Block { items, .. } => {
            for item in items {
                flatten_scalars(item, out);
            }
        }
        GenericIfData::TaggedStruct(_) | GenericIfData::TaggedUnion(_) | GenericIfData::None => {}
        other => out.push(other),
    }
}

fn parse_event_item(val: &GenericIfData) -> Option<A2lXcpEvent> {
    // Standard ASAM XCP EVENT block order:
    // char[101] name, char[9] short_name, uint channel, enum daq_event_type,
    // uchar max_daq_list, uchar time_cycle, uchar time_unit, uchar priority
    let mut scalars = Vec::new();
    flatten_scalars(val, &mut scalars);
    if scalars.len() < 3 {
        return None;
    }
    let name = as_string(scalars[0])?;
    let short_name = as_string(scalars[1]).filter(|s| !s.is_empty());
    let channel = as_u32(scalars[2])?;
    let daq_event_type = scalars.get(3).and_then(|v| as_string(v));
    let max_daq_list = scalars.get(4).and_then(|v| as_u32(v));
    let time_cycle = scalars.get(5).and_then(|v| as_u32(v));
    let time_unit = scalars.get(6).and_then(|v| as_u32(v));
    let priority = scalars.get(7).and_then(|v| as_u32(v));
    Some(A2lXcpEvent {
        channel,
        name,
        short_name,
        time_cycle,
        time_unit,
        priority,
        max_daq_list,
        daq_event_type,
    })
}

fn parse_xcp_can(val: &GenericIfData, out: &mut A2lXcpCanInfo) {
    match val {
        GenericIfData::TaggedStruct(map) | GenericIfData::TaggedUnion(map) => {
            for (tag, items) in map {
                for item in items {
                    match tag.as_str() {
                        "CAN_ID_MASTER" => {
                            if let Some(id) = first_u32(&item.data) {
                                out.can_id_master = Some(id);
                            }
                        }
                        "CAN_ID_SLAVE" => {
                            if let Some(id) = first_u32(&item.data) {
                                out.can_id_slave = Some(id);
                            }
                        }
                        "BAUDRATE" => {
                            if let Some(baud) = first_u32(&item.data) {
                                out.baudrate = Some(baud);
                            }
                        }
                        "CAN_FD" => {
                            out.can_fd = Some(true);
                        }
                        _ => parse_xcp_can(&item.data, out),
                    }
                }
            }
        }
        GenericIfData::Sequence(items)
        | GenericIfData::Struct(_, _, items)
        | GenericIfData::Array(items)
        | GenericIfData::Block { items, .. } => {
            for item in items {
                parse_xcp_can(item, out);
            }
        }
        _ => {}
    }
}

fn parse_xcp_eth(val: &GenericIfData, out: &mut A2lXcpEthInfo) {
    // Standard ASAM XCP_ON_TCP_IP / XCP_ON_UDP_IP:
    // uint version, uint port, taggedstruct { "ADDRESS" char[...]; ... }
    let mut scalars = Vec::new();
    flatten_scalars(val, &mut scalars);
    if scalars.len() >= 2 && out.port.is_none() {
        if let Some(port) = as_u32(scalars[1]) {
            if port > 0 && port <= 65535 {
                out.port = Some(port);
            }
        }
    }
    walk_eth_tags(val, out);
}

fn walk_eth_tags(val: &GenericIfData, out: &mut A2lXcpEthInfo) {
    match val {
        GenericIfData::TaggedStruct(map) | GenericIfData::TaggedUnion(map) => {
            for (tag, items) in map {
                for item in items {
                    match tag.as_str() {
                        "ADDRESS" | "IPV6" => {
                            if let Some(addr) = first_string(&item.data) {
                                if !addr.is_empty() {
                                    out.ip = Some(addr);
                                }
                            }
                        }
                        "PORT" => {
                            if let Some(port) = first_u32(&item.data) {
                                out.port = Some(port);
                            }
                        }
                        _ => walk_eth_tags(&item.data, out),
                    }
                }
            }
        }
        GenericIfData::Sequence(items)
        | GenericIfData::Struct(_, _, items)
        | GenericIfData::Array(items)
        | GenericIfData::Block { items, .. } => {
            for item in items {
                walk_eth_tags(item, out);
            }
        }
        _ => {}
    }
}

fn walk_xcp_ifdata(val: &GenericIfData, out: &mut A2lXcpIfData) {
    match val {
        GenericIfData::TaggedStruct(map) | GenericIfData::TaggedUnion(map) => {
            for (tag, items) in map {
                for item in items {
                    match tag.as_str() {
                        "EVENT" => {
                            if let Some(ev) = parse_event_item(&item.data) {
                                if !out.events.iter().any(|e| e.channel == ev.channel) {
                                    out.events.push(ev);
                                }
                            }
                        }
                        "XCP_ON_CAN" => {
                            let mut info = out.can.clone().unwrap_or(A2lXcpCanInfo {
                                can_id_master: None,
                                can_id_slave: None,
                                baudrate: None,
                                can_fd: None,
                            });
                            parse_xcp_can(&item.data, &mut info);
                            out.can = Some(info);
                        }
                        "XCP_ON_UDP_IP" => {
                            let mut info = out.udp.clone().unwrap_or(A2lXcpEthInfo {
                                transport: "udp".to_string(),
                                ip: None,
                                port: None,
                            });
                            parse_xcp_eth(&item.data, &mut info);
                            out.udp = Some(info);
                        }
                        "XCP_ON_TCP_IP" => {
                            let mut info = out.tcp.clone().unwrap_or(A2lXcpEthInfo {
                                transport: "tcp".to_string(),
                                ip: None,
                                port: None,
                            });
                            parse_xcp_eth(&item.data, &mut info);
                            out.tcp = Some(info);
                        }
                        _ => walk_xcp_ifdata(&item.data, out),
                    }
                }
            }
        }
        GenericIfData::Sequence(items)
        | GenericIfData::Struct(_, _, items)
        | GenericIfData::Array(items)
        | GenericIfData::Block { items, .. } => {
            for item in items {
                walk_xcp_ifdata(item, out);
            }
        }
        _ => {}
    }
}

pub fn extract_module_xcp_ifdata(if_data_list: &[IfData]) -> Option<A2lXcpIfData> {
    let mut out = A2lXcpIfData {
        can: None,
        udp: None,
        tcp: None,
        events: Vec::new(),
        raw: Vec::new(),
    };

    for if_data in if_data_list {
        let Some(root) = &if_data.ifdata_items else {
            continue;
        };
        let is_xcp = is_xcp_ifdata(root);
        if is_xcp {
            walk_xcp_ifdata(root, &mut out);
            out.raw.push(generic_ifdata_to_json(root));
        }
    }

    out.events.sort_by_key(|e| e.channel);

    if out.can.is_none()
        && out.udp.is_none()
        && out.tcp.is_none()
        && out.events.is_empty()
        && out.raw.is_empty()
    {
        None
    } else {
        Some(out)
    }
}

fn is_xcp_ifdata(val: &GenericIfData) -> bool {
    match val {
        GenericIfData::TaggedStruct(map) | GenericIfData::TaggedUnion(map) => {
            if map.contains_key("XCP") || map.contains_key("XCPplus") {
                return true;
            }
            map.values()
                .flat_map(|v| v.iter())
                .any(|item| is_xcp_ifdata(&item.data))
        }
        GenericIfData::Sequence(items)
        | GenericIfData::Struct(_, _, items)
        | GenericIfData::Block { items, .. } => items.iter().any(is_xcp_ifdata),
        _ => false,
    }
}

pub fn extract_measurement_event(if_data_list: &[IfData]) -> Option<u32> {
    for if_data in if_data_list {
        if let Some(root) = &if_data.ifdata_items {
            if let Some(ev) = find_first_event_ref(root) {
                return Some(ev);
            }
        }
    }
    None
}

fn find_first_event_ref(val: &GenericIfData) -> Option<u32> {
    match val {
        GenericIfData::TaggedStruct(map) | GenericIfData::TaggedUnion(map) => {
            if let Some(items) = map.get("EVENT") {
                for item in items {
                    if let Some(channel) = first_u32(&item.data) {
                        return Some(channel);
                    }
                }
            }
            for items in map.values() {
                for item in items {
                    if let Some(channel) = find_first_event_ref(&item.data) {
                        return Some(channel);
                    }
                }
            }
            None
        }
        GenericIfData::Sequence(items)
        | GenericIfData::Struct(_, _, items)
        | GenericIfData::Array(items)
        | GenericIfData::Block { items, .. } => items.iter().find_map(find_first_event_ref),
        _ => None,
    }
}
