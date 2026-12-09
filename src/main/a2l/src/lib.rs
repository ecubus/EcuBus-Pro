mod ifdata;
mod model;

use std::collections::HashSet;

use a2lfile::{A2lFile, A2lObjectName, Module};
use napi::bindgen_prelude::*;
use napi_derive::napi;

use crate::ifdata::{extract_module_xcp_ifdata, A2lXcpIfData};
use crate::model::{
    build_content, build_summary, convert_axis_pts, convert_characteristic, convert_compu_method,
    convert_group, convert_measurement, A2lContent, A2lGroup, A2lSummary, A2lSymbol,
    A2lSymbolBrief, A2lSymbolQuery, A2lSymbolQueryResult,
};

struct ParsedDoc {
    file_path: Option<String>,
    a2l: A2lFile,
    warnings: Vec<String>,
}

fn select_module<'a>(a2l: &'a A2lFile, module_name: Option<&str>) -> Result<&'a Module> {
    if let Some(name) = module_name {
        if !name.is_empty() {
            return a2l.project.module.get(name).ok_or_else(|| {
                Error::new(
                    Status::InvalidArg,
                    format!("A2L module '{}' not found", name),
                )
            });
        }
    }
    a2l.project
        .module
        .first()
        .ok_or_else(|| Error::new(Status::GenericFailure, "A2L file contains no MODULE"))
}

fn collect_group_members(module: &Module, group_name: &str) -> HashSet<String> {
    let mut visited = HashSet::new();
    let mut members = HashSet::new();
    let mut stack = vec![group_name.to_string()];

    while let Some(name) = stack.pop() {
        if !visited.insert(name.clone()) {
            continue;
        }
        if let Some(group) = module.group.get(&name) {
            if let Some(rm) = &group.ref_measurement {
                for item in &rm.identifier_list {
                    members.insert(item.clone());
                }
            }
            if let Some(rc) = &group.ref_characteristic {
                for item in &rc.identifier_list {
                    members.insert(item.clone());
                }
            }
            if let Some(sg) = &group.sub_group {
                for sub in &sg.identifier_list {
                    stack.push(sub.clone());
                }
            }
        }
    }
    members
}

#[napi]
pub struct A2lDocument {
    inner: Option<ParsedDoc>,
}

impl A2lDocument {
    fn from_parsed(file_path: Option<String>, a2l: A2lFile, warnings: Vec<String>) -> Self {
        Self {
            inner: Some(ParsedDoc {
                file_path,
                a2l,
                warnings,
            }),
        }
    }

    fn doc(&self) -> Result<&ParsedDoc> {
        self.inner
            .as_ref()
            .ok_or_else(|| Error::new(Status::GenericFailure, "A2L document has been closed"))
    }
}

#[napi]
impl A2lDocument {
    /// Return summary metadata and counts for all modules in the A2L document.
    #[napi]
    pub fn get_summary(&self) -> Result<A2lSummary> {
        let doc = self.doc()?;
        Ok(build_summary(
            &doc.a2l,
            doc.file_path.as_deref(),
            &doc.warnings,
        ))
    }

    /// Return the full structured content of a module (defaults to the first module).
    #[napi]
    pub fn get_content(&self, module_name: Option<String>) -> Result<A2lContent> {
        let doc = self.doc()?;
        let module = select_module(&doc.a2l, module_name.as_deref())?;
        Ok(build_content(
            &doc.a2l,
            module,
            doc.file_path.as_deref(),
            &doc.warnings,
        ))
    }

    /// Extract XCP transport settings and DAQ events from module-level IF_DATA XCP blocks.
    #[napi]
    pub fn get_xcp_if_data(&self, module_name: Option<String>) -> Result<Option<A2lXcpIfData>> {
        let doc = self.doc()?;
        let module = select_module(&doc.a2l, module_name.as_deref())?;
        Ok(extract_module_xcp_ifdata(&module.if_data))
    }

    /// Return all GROUP definitions for a module (defaults to the first module).
    #[napi]
    pub fn get_groups(&self, module_name: Option<String>) -> Result<Vec<A2lGroup>> {
        let doc = self.doc()?;
        let module = select_module(&doc.a2l, module_name.as_deref())?;
        Ok(module.group.iter().map(convert_group).collect())
    }

    /// Look up a single measurement, characteristic, or axis_pts by exact name.
    #[napi]
    pub fn get_symbol(
        &self,
        name: String,
        module_name: Option<String>,
    ) -> Result<Option<A2lSymbol>> {
        let doc = self.doc()?;
        let module = select_module(&doc.a2l, module_name.as_deref())?;

        if let Some(m) = module.measurement.get(&name) {
            let meas = convert_measurement(module, m);
            let cm = module
                .compu_method
                .get(&m.conversion)
                .map(convert_compu_method);
            return Ok(Some(A2lSymbol {
                kind: "measurement".to_string(),
                name: meas.name.clone(),
                description: meas.description.clone(),
                address: meas.ecu_address,
                ecu_address_extension: meas.ecu_address_extension,
                data_type: Some(meas.data_type.clone()),
                size: Some(meas.size),
                byte_order: meas.byte_order.clone(),
                conversion: meas.conversion.clone(),
                unit: meas.unit.clone(),
                lower_limit: meas.lower_limit,
                upper_limit: meas.upper_limit,
                measurement: Some(meas),
                characteristic: None,
                axis_pts: None,
                compu_method: cm,
            }));
        }

        if let Some(c) = module.characteristic.get(&name) {
            let ch = convert_characteristic(module, c);
            let cm = module
                .compu_method
                .get(&c.conversion)
                .map(convert_compu_method);
            return Ok(Some(A2lSymbol {
                kind: "characteristic".to_string(),
                name: ch.name.clone(),
                description: ch.description.clone(),
                address: Some(ch.address),
                ecu_address_extension: ch.ecu_address_extension,
                data_type: ch.data_type.clone(),
                size: ch.size,
                byte_order: ch.byte_order.clone(),
                conversion: ch.conversion.clone(),
                unit: ch.unit.clone(),
                lower_limit: ch.lower_limit,
                upper_limit: ch.upper_limit,
                measurement: None,
                characteristic: Some(ch),
                axis_pts: None,
                compu_method: cm,
            }));
        }

        if let Some(ap) = module.axis_pts.get(&name) {
            let axis = convert_axis_pts(module, ap);
            let cm = module
                .compu_method
                .get(&ap.conversion)
                .map(convert_compu_method);
            return Ok(Some(A2lSymbol {
                kind: "axis".to_string(),
                name: axis.name.clone(),
                description: axis.description.clone(),
                address: Some(axis.address),
                ecu_address_extension: axis.ecu_address_extension,
                data_type: None,
                size: None,
                byte_order: axis.byte_order.clone(),
                conversion: axis.conversion.clone(),
                unit: axis.unit.clone(),
                lower_limit: axis.lower_limit,
                upper_limit: axis.upper_limit,
                measurement: None,
                characteristic: None,
                axis_pts: Some(axis),
                compu_method: cm,
            }));
        }

        Ok(None)
    }

    /// Filter and paginate symbols across measurements, characteristics, and axis_pts.
    #[napi]
    pub fn query_symbols(&self, filter: Option<A2lSymbolQuery>) -> Result<A2lSymbolQueryResult> {
        let doc = self.doc()?;
        let filter = filter.unwrap_or(A2lSymbolQuery {
            query: None,
            kind: None,
            module_name: None,
            group: None,
            offset: None,
            limit: None,
        });
        let module = select_module(&doc.a2l, filter.module_name.as_deref())?;
        let query_lc = filter
            .query
            .as_deref()
            .map(|q| q.trim().to_lowercase())
            .filter(|q| !q.is_empty());
        let kind_filter = filter
            .kind
            .as_deref()
            .map(|k| k.trim().to_lowercase())
            .filter(|k| !k.is_empty() && k != "all");
        let group_members = filter
            .group
            .as_deref()
            .map(|g| g.trim())
            .filter(|g| !g.is_empty())
            .map(|g| collect_group_members(module, g));

        let offset = filter.offset.unwrap_or(0) as usize;
        let limit = filter.limit.unwrap_or(200).min(10_000) as usize;

        let matches_filters = |name: &str, desc: &str| -> bool {
            if let Some(ref members) = group_members {
                if !members.contains(name) {
                    return false;
                }
            }
            if let Some(ref q) = query_lc {
                if !name.to_lowercase().contains(q) && !desc.to_lowercase().contains(q) {
                    return false;
                }
            }
            true
        };

        let mut total: usize = 0;
        let mut items: Vec<A2lSymbolBrief> = Vec::new();

        let include_meas = kind_filter
            .as_deref()
            .map(|k| k == "measurement")
            .unwrap_or(true);
        let include_char = kind_filter
            .as_deref()
            .map(|k| k == "characteristic")
            .unwrap_or(true);
        let include_axis = kind_filter
            .as_deref()
            .map(|k| k == "axis")
            .unwrap_or(true);

        if include_meas {
            for m in module.measurement.iter() {
                if !matches_filters(m.get_name(), &m.long_identifier) {
                    continue;
                }
                if total >= offset && items.len() < limit {
                    let conv = convert_measurement(module, m);
                    items.push(A2lSymbolBrief {
                        kind: "measurement".to_string(),
                        name: conv.name,
                        description: conv.description,
                        address: conv.ecu_address,
                        ecu_address_extension: conv.ecu_address_extension,
                        data_type: Some(conv.data_type),
                        size: Some(conv.size),
                        conversion: conv.conversion,
                        unit: conv.unit,
                        lower_limit: conv.lower_limit,
                        upper_limit: conv.upper_limit,
                    });
                }
                total += 1;
            }
        }

        if include_char {
            for c in module.characteristic.iter() {
                if !matches_filters(c.get_name(), &c.long_identifier) {
                    continue;
                }
                if total >= offset && items.len() < limit {
                    let conv = convert_characteristic(module, c);
                    items.push(A2lSymbolBrief {
                        kind: "characteristic".to_string(),
                        name: conv.name,
                        description: conv.description,
                        address: Some(conv.address),
                        ecu_address_extension: conv.ecu_address_extension,
                        data_type: conv.data_type,
                        size: conv.size,
                        conversion: conv.conversion,
                        unit: conv.unit,
                        lower_limit: conv.lower_limit,
                        upper_limit: conv.upper_limit,
                    });
                }
                total += 1;
            }
        }

        if include_axis {
            for ap in module.axis_pts.iter() {
                if !matches_filters(ap.get_name(), &ap.long_identifier) {
                    continue;
                }
                if total >= offset && items.len() < limit {
                    let conv = convert_axis_pts(module, ap);
                    items.push(A2lSymbolBrief {
                        kind: "axis".to_string(),
                        name: conv.name,
                        description: conv.description,
                        address: Some(conv.address),
                        ecu_address_extension: conv.ecu_address_extension,
                        data_type: None,
                        size: None,
                        conversion: conv.conversion,
                        unit: conv.unit,
                        lower_limit: conv.lower_limit,
                        upper_limit: conv.upper_limit,
                    });
                }
                total += 1;
            }
        }

        Ok(A2lSymbolQueryResult {
            total: total as u32,
            items,
        })
    }

    /// Release the underlying parsed A2L AST immediately.
    #[napi]
    pub fn close(&mut self) {
        self.inner = None;
    }
}

pub struct OpenFileTask {
    file_path: String,
    strict: bool,
}

#[napi]
impl Task for OpenFileTask {
    type Output = A2lDocument;
    type JsValue = A2lDocument;

    fn compute(&mut self) -> Result<Self::Output> {
        let (a2l, warnings) = a2lfile::load(&self.file_path, None, self.strict)
            .map_err(|e| Error::new(Status::GenericFailure, e.to_string()))?;
        let warning_strings = warnings.into_iter().map(|w| w.to_string()).collect();
        Ok(A2lDocument::from_parsed(
            Some(self.file_path.clone()),
            a2l,
            warning_strings,
        ))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct OpenStringTask {
    content: String,
    strict: bool,
}

#[napi]
impl Task for OpenStringTask {
    type Output = A2lDocument;
    type JsValue = A2lDocument;

    fn compute(&mut self) -> Result<Self::Output> {
        let (a2l, warnings) = a2lfile::load_from_string(&self.content, None, self.strict)
            .map_err(|e| Error::new(Status::GenericFailure, e.to_string()))?;
        let warning_strings = warnings.into_iter().map(|w| w.to_string()).collect();
        Ok(A2lDocument::from_parsed(None, a2l, warning_strings))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

/// Asynchronously parse an A2L file on the libuv worker thread pool.
#[napi(js_name = "openA2lFile")]
pub fn open_a2l_file(file_path: String, strict: Option<bool>) -> AsyncTask<OpenFileTask> {
    AsyncTask::new(OpenFileTask {
        file_path,
        strict: strict.unwrap_or(false),
    })
}

/// Synchronously parse an A2L file.
#[napi(js_name = "openA2lFileSync")]
pub fn open_a2l_file_sync(file_path: String, strict: Option<bool>) -> Result<A2lDocument> {
    let (a2l, warnings) = a2lfile::load(&file_path, None, strict.unwrap_or(false))
        .map_err(|e| Error::new(Status::GenericFailure, e.to_string()))?;
    let warning_strings = warnings.into_iter().map(|w| w.to_string()).collect();
    Ok(A2lDocument::from_parsed(
        Some(file_path),
        a2l,
        warning_strings,
    ))
}

/// Asynchronously parse A2L text content on the libuv worker thread pool.
#[napi(js_name = "openA2lString")]
pub fn open_a2l_string(content: String, strict: Option<bool>) -> AsyncTask<OpenStringTask> {
    AsyncTask::new(OpenStringTask {
        content,
        strict: strict.unwrap_or(false),
    })
}

/// Synchronously parse A2L text content.
#[napi(js_name = "openA2lStringSync")]
pub fn open_a2l_string_sync(content: String, strict: Option<bool>) -> Result<A2lDocument> {
    let (a2l, warnings) = a2lfile::load_from_string(&content, None, strict.unwrap_or(false))
        .map_err(|e| Error::new(Status::GenericFailure, e.to_string()))?;
    let warning_strings = warnings.into_iter().map(|w| w.to_string()).collect();
    Ok(A2lDocument::from_parsed(None, a2l, warning_strings))
}
