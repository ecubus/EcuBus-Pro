use a2lfile::{
    A2lFile, A2lObjectName, AddrType, AxisDescr, AxisDescrAttribute, AxisPts, ByteOrderEnum,
    Characteristic, CharacteristicType, CompuMethod, CompuTab, CompuVtab, CompuVtabRange,
    ConversionType, DataType, Function, Group, IndexMode, Measurement, MemoryAttribute,
    MemorySegment, MemoryType, ModCommon, Module, PrgType, RecordLayout,
};
use napi_derive::napi;

use crate::ifdata::{
    extract_measurement_event, extract_module_xcp_ifdata, A2lXcpEvent, A2lXcpIfData,
};

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lVersionInfo {
    pub major: u32,
    pub minor: u32,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lModuleSummary {
    pub name: String,
    pub description: String,
    pub measurement_count: u32,
    pub characteristic_count: u32,
    pub axis_pts_count: u32,
    pub compu_method_count: u32,
    pub record_layout_count: u32,
    pub group_count: u32,
    pub function_count: u32,
    pub event_count: u32,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lSummary {
    pub file_path: Option<String>,
    #[napi(js_name = "asap2Version")]
    pub asap2_version: Option<A2lVersionInfo>,
    pub project_name: String,
    pub project_description: String,
    pub modules: Vec<A2lModuleSummary>,
    pub warnings: Vec<String>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lModCommon {
    pub comment: String,
    pub byte_order: Option<String>,
    pub data_size: Option<u32>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lMeasurement {
    pub name: String,
    pub description: String,
    pub data_type: String,
    pub size: u32,
    pub conversion: String,
    pub resolution: u32,
    pub accuracy: f64,
    pub lower_limit: f64,
    pub upper_limit: f64,
    pub ecu_address: Option<u32>,
    pub ecu_address_extension: i32,
    pub byte_order: Option<String>,
    pub bit_mask: Option<f64>,
    pub array_size: Option<u32>,
    pub matrix_dim: Option<Vec<u32>>,
    pub format: Option<String>,
    pub unit: Option<String>,
    pub display_identifier: Option<String>,
    pub symbol_link: Option<String>,
    pub read_write: bool,
    pub event_channel: Option<u32>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lAxisDescr {
    pub attribute: String,
    pub input_quantity: String,
    pub conversion: String,
    pub max_axis_points: u32,
    pub lower_limit: f64,
    pub upper_limit: f64,
    pub axis_pts_ref: Option<String>,
    pub byte_order: Option<String>,
    pub format: Option<String>,
    pub unit: Option<String>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lCharacteristic {
    pub name: String,
    pub description: String,
    pub characteristic_type: String,
    pub address: u32,
    pub ecu_address_extension: i32,
    pub deposit: String,
    pub data_type: Option<String>,
    pub size: Option<u32>,
    pub max_diff: f64,
    pub conversion: String,
    pub lower_limit: f64,
    pub upper_limit: f64,
    pub byte_order: Option<String>,
    pub bit_mask: Option<f64>,
    pub number: Option<u32>,
    pub matrix_dim: Option<Vec<u32>>,
    pub format: Option<String>,
    pub unit: Option<String>,
    pub display_identifier: Option<String>,
    pub symbol_link: Option<String>,
    pub read_only: bool,
    pub axis_descr: Vec<A2lAxisDescr>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lAxisPts {
    pub name: String,
    pub description: String,
    pub address: u32,
    pub ecu_address_extension: i32,
    pub input_quantity: String,
    pub deposit_record: String,
    pub max_diff: f64,
    pub conversion: String,
    pub max_axis_points: u32,
    pub lower_limit: f64,
    pub upper_limit: f64,
    pub byte_order: Option<String>,
    pub format: Option<String>,
    pub unit: Option<String>,
    pub read_only: bool,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lCompuCoeffs {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub d: f64,
    pub e: f64,
    pub f: f64,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lCompuCoeffsLinear {
    pub a: f64,
    pub b: f64,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lCompuMethod {
    pub name: String,
    pub description: String,
    pub conversion_type: String,
    pub format: String,
    pub unit: String,
    pub coeffs: Option<A2lCompuCoeffs>,
    pub coeffs_linear: Option<A2lCompuCoeffsLinear>,
    pub compu_tab_ref: Option<String>,
    pub formula: Option<String>,
    pub formula_inv: Option<String>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lCompuTabEntry {
    pub in_val: f64,
    pub out_val: f64,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lCompuTab {
    pub name: String,
    pub description: String,
    pub conversion_type: String,
    pub entries: Vec<A2lCompuTabEntry>,
    pub default_value: Option<String>,
    pub default_value_numeric: Option<f64>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lCompuVtabEntry {
    pub in_val: f64,
    pub out_val: String,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lCompuVtab {
    pub name: String,
    pub description: String,
    pub entries: Vec<A2lCompuVtabEntry>,
    pub default_value: Option<String>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lCompuVtabRangeEntry {
    pub min: f64,
    pub max: f64,
    pub out_val: String,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lCompuVtabRange {
    pub name: String,
    pub description: String,
    pub entries: Vec<A2lCompuVtabRangeEntry>,
    pub default_value: Option<String>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lFncValues {
    pub position: u32,
    pub data_type: String,
    pub size: u32,
    pub index_mode: String,
    pub address_type: String,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lRecordLayout {
    pub name: String,
    pub fnc_values: Option<A2lFncValues>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lGroup {
    pub name: String,
    pub description: String,
    pub is_root: bool,
    pub sub_groups: Vec<String>,
    pub ref_measurements: Vec<String>,
    pub ref_characteristics: Vec<String>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lFunction {
    pub name: String,
    pub description: String,
    pub sub_functions: Vec<String>,
    pub in_measurements: Vec<String>,
    pub out_measurements: Vec<String>,
    pub loc_measurements: Vec<String>,
    pub def_characteristics: Vec<String>,
    pub ref_characteristics: Vec<String>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lMemorySegment {
    pub name: String,
    pub description: String,
    pub prg_type: String,
    pub memory_type: String,
    pub attribute: String,
    pub address: u32,
    pub size: u32,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lContent {
    pub file_path: Option<String>,
    #[napi(js_name = "asap2Version")]
    pub asap2_version: Option<A2lVersionInfo>,
    pub project_name: String,
    pub project_description: String,
    pub module_name: String,
    pub module_description: String,
    pub mod_common: Option<A2lModCommon>,
    pub measurements: Vec<A2lMeasurement>,
    pub characteristics: Vec<A2lCharacteristic>,
    pub axis_pts: Vec<A2lAxisPts>,
    pub compu_methods: Vec<A2lCompuMethod>,
    pub compu_tabs: Vec<A2lCompuTab>,
    pub compu_vtabs: Vec<A2lCompuVtab>,
    pub compu_vtab_ranges: Vec<A2lCompuVtabRange>,
    pub record_layouts: Vec<A2lRecordLayout>,
    pub groups: Vec<A2lGroup>,
    pub functions: Vec<A2lFunction>,
    pub memory_segments: Vec<A2lMemorySegment>,
    pub xcp_events: Vec<A2lXcpEvent>,
    pub xcp_if_data: Option<A2lXcpIfData>,
    pub warnings: Vec<String>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lSymbol {
    pub kind: String,
    pub name: String,
    pub description: String,
    pub address: Option<u32>,
    pub ecu_address_extension: i32,
    pub data_type: Option<String>,
    pub size: Option<u32>,
    pub byte_order: Option<String>,
    pub conversion: String,
    pub unit: Option<String>,
    pub lower_limit: f64,
    pub upper_limit: f64,
    pub measurement: Option<A2lMeasurement>,
    pub characteristic: Option<A2lCharacteristic>,
    pub axis_pts: Option<A2lAxisPts>,
    pub compu_method: Option<A2lCompuMethod>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lSymbolBrief {
    pub kind: String,
    pub name: String,
    pub description: String,
    pub address: Option<u32>,
    pub ecu_address_extension: i32,
    pub data_type: Option<String>,
    pub size: Option<u32>,
    pub conversion: String,
    pub unit: Option<String>,
    pub lower_limit: f64,
    pub upper_limit: f64,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lSymbolQuery {
    pub query: Option<String>,
    pub kind: Option<String>,
    pub module_name: Option<String>,
    pub group: Option<String>,
    pub offset: Option<u32>,
    pub limit: Option<u32>,
}

#[napi(object)]
#[derive(Clone, Debug)]
pub struct A2lSymbolQueryResult {
    pub total: u32,
    pub items: Vec<A2lSymbolBrief>,
}

pub fn data_type_name(dt: DataType) -> &'static str {
    match dt {
        DataType::Ubyte => "UBYTE",
        DataType::Sbyte => "SBYTE",
        DataType::Uword => "UWORD",
        DataType::Sword => "SWORD",
        DataType::Ulong => "ULONG",
        DataType::Slong => "SLONG",
        DataType::AUint64 => "A_UINT64",
        DataType::AInt64 => "A_INT64",
        DataType::Float16Ieee => "FLOAT16_IEEE",
        DataType::Float32Ieee => "FLOAT32_IEEE",
        DataType::Float64Ieee => "FLOAT64_IEEE",
    }
}

pub fn data_type_size(dt: DataType) -> u32 {
    match dt {
        DataType::Ubyte | DataType::Sbyte => 1,
        DataType::Uword | DataType::Sword | DataType::Float16Ieee => 2,
        DataType::Ulong | DataType::Slong | DataType::Float32Ieee => 4,
        DataType::AUint64 | DataType::AInt64 | DataType::Float64Ieee => 8,
    }
}

pub fn byte_order_name(bo: ByteOrderEnum) -> &'static str {
    match bo {
        ByteOrderEnum::LittleEndian => "LITTLE_ENDIAN",
        ByteOrderEnum::BigEndian => "BIG_ENDIAN",
        ByteOrderEnum::MsbLast => "MSB_LAST",
        ByteOrderEnum::MsbFirst => "MSB_FIRST",
        ByteOrderEnum::MsbFirstMswLast => "MSB_FIRST_MSW_LAST",
        ByteOrderEnum::MsbLastMswFirst => "MSB_LAST_MSW_FIRST",
    }
}

pub fn conversion_type_name(ct: ConversionType) -> &'static str {
    match ct {
        ConversionType::Identical => "IDENTICAL",
        ConversionType::Form => "FORM",
        ConversionType::Linear => "LINEAR",
        ConversionType::RatFunc => "RAT_FUNC",
        ConversionType::TabIntp => "TAB_INTP",
        ConversionType::TabNointp => "TAB_NOINTP",
        ConversionType::TabVerb => "TAB_VERB",
    }
}

pub fn characteristic_type_name(ct: CharacteristicType) -> &'static str {
    match ct {
        CharacteristicType::Ascii => "ASCII",
        CharacteristicType::Curve => "CURVE",
        CharacteristicType::Map => "MAP",
        CharacteristicType::Cuboid => "CUBOID",
        CharacteristicType::Cube4 => "CUBE_4",
        CharacteristicType::Cube5 => "CUBE_5",
        CharacteristicType::ValBlk => "VAL_BLK",
        CharacteristicType::Value => "VALUE",
    }
}

fn axis_descr_attr_name(attr: AxisDescrAttribute) -> &'static str {
    match attr {
        AxisDescrAttribute::CurveAxis => "CURVE_AXIS",
        AxisDescrAttribute::ComAxis => "COM_AXIS",
        AxisDescrAttribute::FixAxis => "FIX_AXIS",
        AxisDescrAttribute::ResAxis => "RES_AXIS",
        AxisDescrAttribute::StdAxis => "STD_AXIS",
    }
}

fn index_mode_name(mode: IndexMode) -> &'static str {
    match mode {
        IndexMode::AlternateCurves => "ALTERNATE_CURVES",
        IndexMode::AlternateWithX => "ALTERNATE_WITH_X",
        IndexMode::AlternateWithY => "ALTERNATE_WITH_Y",
        IndexMode::ColumnDir => "COLUMN_DIR",
        IndexMode::RowDir => "ROW_DIR",
    }
}

fn addr_type_name(at: AddrType) -> &'static str {
    match at {
        AddrType::Pbyte => "PBYTE",
        AddrType::Pword => "PWORD",
        AddrType::Plong => "PLONG",
        AddrType::Plonglong => "PLONGLONG",
        AddrType::Direct => "DIRECT",
    }
}

fn memory_type_name(mt: MemoryType) -> &'static str {
    match mt {
        MemoryType::Eeprom => "EEPROM",
        MemoryType::Eprom => "EPROM",
        MemoryType::Flash => "FLASH",
        MemoryType::Ram => "RAM",
        MemoryType::Rom => "ROM",
        MemoryType::Register => "REGISTER",
        MemoryType::NotInEcu => "NOT_IN_ECU",
    }
}

fn memory_attr_name(ma: MemoryAttribute) -> &'static str {
    match ma {
        MemoryAttribute::Intern => "INTERN",
        MemoryAttribute::Extern => "EXTERN",
    }
}

fn prg_type_name(pt: PrgType) -> &'static str {
    match pt {
        PrgType::CalibrationVariables => "CALIBRATION_VARIABLES",
        PrgType::Code => "CODE",
        PrgType::Data => "DATA",
        PrgType::ExcludeFromFlash => "EXCLUDE_FROM_FLASH",
        PrgType::OfflineData => "OFFLINE_DATA",
        PrgType::Reserved => "RESERVED",
        PrgType::Seram => "SERAM",
        PrgType::Variables => "VARIABLES",
    }
}

fn resolve_unit(module: &Module, explicit: Option<&str>, conversion: &str) -> Option<String> {
    if let Some(u) = explicit {
        if !u.is_empty() {
            return Some(u.to_string());
        }
    }
    if conversion != "NO_COMPU_METHOD" {
        if let Some(cm) = module.compu_method.get(conversion) {
            if !cm.unit.is_empty() {
                return Some(cm.unit.clone());
            }
        }
    }
    None
}

fn default_byte_order(module: &Module) -> Option<String> {
    module
        .mod_common
        .as_ref()
        .and_then(|mc| mc.byte_order.as_ref())
        .map(|bo| byte_order_name(bo.byte_order).to_string())
}

pub fn convert_mod_common(mc: &ModCommon) -> A2lModCommon {
    A2lModCommon {
        comment: mc.comment.clone(),
        byte_order: mc
            .byte_order
            .as_ref()
            .map(|bo| byte_order_name(bo.byte_order).to_string()),
        data_size: mc.data_size.as_ref().map(|ds| ds.size as u32),
    }
}

pub fn convert_measurement(module: &Module, m: &Measurement) -> A2lMeasurement {
    let bo = m
        .byte_order
        .as_ref()
        .map(|b| byte_order_name(b.byte_order).to_string())
        .or_else(|| default_byte_order(module));
    let unit = resolve_unit(
        module,
        m.phys_unit.as_ref().map(|u| u.unit.as_str()),
        &m.conversion,
    );
    A2lMeasurement {
        name: m.get_name().to_string(),
        description: m.long_identifier.clone(),
        data_type: data_type_name(m.datatype).to_string(),
        size: data_type_size(m.datatype),
        conversion: m.conversion.clone(),
        resolution: m.resolution as u32,
        accuracy: m.accuracy,
        lower_limit: m.lower_limit,
        upper_limit: m.upper_limit,
        ecu_address: m.ecu_address.as_ref().map(|a| a.address),
        ecu_address_extension: m
            .ecu_address_extension
            .as_ref()
            .map(|e| e.extension as i32)
            .unwrap_or(0),
        byte_order: bo,
        bit_mask: m.bit_mask.as_ref().map(|b| b.mask as f64),
        array_size: m.array_size.as_ref().map(|a| a.number as u32),
        matrix_dim: m
            .matrix_dim
            .as_ref()
            .map(|md| md.dim_list.iter().map(|d| *d as u32).collect()),
        format: m.format.as_ref().map(|f| f.format_string.clone()),
        unit,
        display_identifier: m
            .display_identifier
            .as_ref()
            .map(|d| d.display_name.clone()),
        symbol_link: m.symbol_link.as_ref().map(|s| s.symbol_name.clone()),
        read_write: m.read_write.is_some(),
        event_channel: extract_measurement_event(&m.if_data),
    }
}

fn convert_axis_descr(ad: &AxisDescr) -> A2lAxisDescr {
    A2lAxisDescr {
        attribute: axis_descr_attr_name(ad.attribute).to_string(),
        input_quantity: ad.input_quantity.clone(),
        conversion: ad.conversion.clone(),
        max_axis_points: ad.max_axis_points as u32,
        lower_limit: ad.lower_limit,
        upper_limit: ad.upper_limit,
        axis_pts_ref: ad.axis_pts_ref.as_ref().map(|r| r.axis_points.clone()),
        byte_order: ad
            .byte_order
            .as_ref()
            .map(|b| byte_order_name(b.byte_order).to_string()),
        format: ad.format.as_ref().map(|f| f.format_string.clone()),
        unit: ad.phys_unit.as_ref().map(|u| u.unit.clone()),
    }
}

fn resolve_deposit_type(module: &Module, deposit: &str) -> Option<(String, u32)> {
    let rl = module.record_layout.get(deposit)?;
    let fnc = rl.fnc_values.as_ref()?;
    Some((
        data_type_name(fnc.datatype).to_string(),
        data_type_size(fnc.datatype),
    ))
}

pub fn convert_characteristic(module: &Module, c: &Characteristic) -> A2lCharacteristic {
    let bo = c
        .byte_order
        .as_ref()
        .map(|b| byte_order_name(b.byte_order).to_string())
        .or_else(|| default_byte_order(module));
    let unit = resolve_unit(
        module,
        c.phys_unit.as_ref().map(|u| u.unit.as_str()),
        &c.conversion,
    );
    let deposit_type = resolve_deposit_type(module, &c.deposit);
    A2lCharacteristic {
        name: c.get_name().to_string(),
        description: c.long_identifier.clone(),
        characteristic_type: characteristic_type_name(c.characteristic_type).to_string(),
        address: c.address,
        ecu_address_extension: c
            .ecu_address_extension
            .as_ref()
            .map(|e| e.extension as i32)
            .unwrap_or(0),
        deposit: c.deposit.clone(),
        data_type: deposit_type.as_ref().map(|(dt, _)| dt.clone()),
        size: deposit_type.map(|(_, sz)| sz),
        max_diff: c.max_diff,
        conversion: c.conversion.clone(),
        lower_limit: c.lower_limit,
        upper_limit: c.upper_limit,
        byte_order: bo,
        bit_mask: c.bit_mask.as_ref().map(|b| b.mask as f64),
        number: c.number.as_ref().map(|n| n.number as u32),
        matrix_dim: c
            .matrix_dim
            .as_ref()
            .map(|md| md.dim_list.iter().map(|d| *d as u32).collect()),
        format: c.format.as_ref().map(|f| f.format_string.clone()),
        unit,
        display_identifier: c
            .display_identifier
            .as_ref()
            .map(|d| d.display_name.clone()),
        symbol_link: c.symbol_link.as_ref().map(|s| s.symbol_name.clone()),
        read_only: c.read_only.is_some(),
        axis_descr: c.axis_descr.iter().map(convert_axis_descr).collect(),
    }
}

pub fn convert_axis_pts(module: &Module, ap: &AxisPts) -> A2lAxisPts {
    let bo = ap
        .byte_order
        .as_ref()
        .map(|b| byte_order_name(b.byte_order).to_string())
        .or_else(|| default_byte_order(module));
    let unit = resolve_unit(
        module,
        ap.phys_unit.as_ref().map(|u| u.unit.as_str()),
        &ap.conversion,
    );
    A2lAxisPts {
        name: ap.get_name().to_string(),
        description: ap.long_identifier.clone(),
        address: ap.address,
        ecu_address_extension: ap
            .ecu_address_extension
            .as_ref()
            .map(|e| e.extension as i32)
            .unwrap_or(0),
        input_quantity: ap.input_quantity.clone(),
        deposit_record: ap.deposit_record.clone(),
        max_diff: ap.max_diff,
        conversion: ap.conversion.clone(),
        max_axis_points: ap.max_axis_points as u32,
        lower_limit: ap.lower_limit,
        upper_limit: ap.upper_limit,
        byte_order: bo,
        format: ap.format.as_ref().map(|f| f.format_string.clone()),
        unit,
        read_only: ap.read_only.is_some(),
    }
}

pub fn convert_compu_method(cm: &CompuMethod) -> A2lCompuMethod {
    A2lCompuMethod {
        name: cm.get_name().to_string(),
        description: cm.long_identifier.clone(),
        conversion_type: conversion_type_name(cm.conversion_type).to_string(),
        format: cm.format.clone(),
        unit: cm.unit.clone(),
        coeffs: cm.coeffs.as_ref().map(|c| A2lCompuCoeffs {
            a: c.a,
            b: c.b,
            c: c.c,
            d: c.d,
            e: c.e,
            f: c.f,
        }),
        coeffs_linear: cm
            .coeffs_linear
            .as_ref()
            .map(|c| A2lCompuCoeffsLinear { a: c.a, b: c.b }),
        compu_tab_ref: cm
            .compu_tab_ref
            .as_ref()
            .map(|r| r.conversion_table.clone()),
        formula: cm.formula.as_ref().map(|f| f.fx.clone()),
        formula_inv: cm
            .formula
            .as_ref()
            .and_then(|f| f.formula_inv.as_ref())
            .map(|fi| fi.gx.clone()),
    }
}

pub fn convert_compu_tab(ct: &CompuTab) -> A2lCompuTab {
    A2lCompuTab {
        name: ct.get_name().to_string(),
        description: ct.long_identifier.clone(),
        conversion_type: conversion_type_name(ct.conversion_type).to_string(),
        entries: ct
            .tab_entry
            .iter()
            .map(|e| A2lCompuTabEntry {
                in_val: e.in_val,
                out_val: e.out_val,
            })
            .collect(),
        default_value: ct
            .default_value
            .as_ref()
            .map(|d| d.display_string.clone()),
        default_value_numeric: ct
            .default_value_numeric
            .as_ref()
            .map(|d| d.display_value),
    }
}

pub fn convert_compu_vtab(cv: &CompuVtab) -> A2lCompuVtab {
    A2lCompuVtab {
        name: cv.get_name().to_string(),
        description: cv.long_identifier.clone(),
        entries: cv
            .value_pairs
            .iter()
            .map(|p| A2lCompuVtabEntry {
                in_val: p.in_val,
                out_val: p.out_val.clone(),
            })
            .collect(),
        default_value: cv
            .default_value
            .as_ref()
            .map(|d| d.display_string.clone()),
    }
}

pub fn convert_compu_vtab_range(cvr: &CompuVtabRange) -> A2lCompuVtabRange {
    A2lCompuVtabRange {
        name: cvr.get_name().to_string(),
        description: cvr.long_identifier.clone(),
        entries: cvr
            .value_triples
            .iter()
            .map(|t| A2lCompuVtabRangeEntry {
                min: t.in_val_min,
                max: t.in_val_max,
                out_val: t.out_val.clone(),
            })
            .collect(),
        default_value: cvr
            .default_value
            .as_ref()
            .map(|d| d.display_string.clone()),
    }
}

pub fn convert_record_layout(rl: &RecordLayout) -> A2lRecordLayout {
    A2lRecordLayout {
        name: rl.get_name().to_string(),
        fnc_values: rl.fnc_values.as_ref().map(|fv| A2lFncValues {
            position: fv.position as u32,
            data_type: data_type_name(fv.datatype).to_string(),
            size: data_type_size(fv.datatype),
            index_mode: index_mode_name(fv.index_mode).to_string(),
            address_type: addr_type_name(fv.address_type).to_string(),
        }),
    }
}

pub fn convert_group(g: &Group) -> A2lGroup {
    A2lGroup {
        name: g.get_name().to_string(),
        description: g.long_identifier.clone(),
        is_root: g.root.is_some(),
        sub_groups: g
            .sub_group
            .as_ref()
            .map(|sg| sg.identifier_list.clone())
            .unwrap_or_default(),
        ref_measurements: g
            .ref_measurement
            .as_ref()
            .map(|rm| rm.identifier_list.clone())
            .unwrap_or_default(),
        ref_characteristics: g
            .ref_characteristic
            .as_ref()
            .map(|rc| rc.identifier_list.clone())
            .unwrap_or_default(),
    }
}

pub fn convert_function(f: &Function) -> A2lFunction {
    A2lFunction {
        name: f.get_name().to_string(),
        description: f.long_identifier.clone(),
        sub_functions: f
            .sub_function
            .as_ref()
            .map(|sf| sf.identifier_list.clone())
            .unwrap_or_default(),
        in_measurements: f
            .in_measurement
            .as_ref()
            .map(|m| m.identifier_list.clone())
            .unwrap_or_default(),
        out_measurements: f
            .out_measurement
            .as_ref()
            .map(|m| m.identifier_list.clone())
            .unwrap_or_default(),
        loc_measurements: f
            .loc_measurement
            .as_ref()
            .map(|m| m.identifier_list.clone())
            .unwrap_or_default(),
        def_characteristics: f
            .def_characteristic
            .as_ref()
            .map(|c| c.identifier_list.clone())
            .unwrap_or_default(),
        ref_characteristics: f
            .ref_characteristic
            .as_ref()
            .map(|c| c.identifier_list.clone())
            .unwrap_or_default(),
    }
}

pub fn convert_memory_segment(ms: &MemorySegment) -> A2lMemorySegment {
    A2lMemorySegment {
        name: ms.get_name().to_string(),
        description: ms.long_identifier.clone(),
        prg_type: prg_type_name(ms.prg_type).to_string(),
        memory_type: memory_type_name(ms.memory_type).to_string(),
        attribute: memory_attr_name(ms.attribute).to_string(),
        address: ms.address,
        size: ms.size,
    }
}

pub fn build_summary(
    a2l: &A2lFile,
    file_path: Option<&str>,
    warnings: &[String],
) -> A2lSummary {
    let asap2_version = a2l.asap2_version.as_ref().map(|v| A2lVersionInfo {
        major: v.version_no as u32,
        minor: v.upgrade_no as u32,
    });
    let modules = a2l
        .project
        .module
        .iter()
        .map(|m| {
            let xcp = extract_module_xcp_ifdata(&m.if_data);
            A2lModuleSummary {
                name: m.get_name().to_string(),
                description: m.long_identifier.clone(),
                measurement_count: m.measurement.len() as u32,
                characteristic_count: m.characteristic.len() as u32,
                axis_pts_count: m.axis_pts.len() as u32,
                compu_method_count: m.compu_method.len() as u32,
                record_layout_count: m.record_layout.len() as u32,
                group_count: m.group.len() as u32,
                function_count: m.function.len() as u32,
                event_count: xcp.map(|x| x.events.len() as u32).unwrap_or(0),
            }
        })
        .collect();

    A2lSummary {
        file_path: file_path.map(|s| s.to_string()),
        asap2_version,
        project_name: a2l.project.name.clone(),
        project_description: a2l.project.long_identifier.clone(),
        modules,
        warnings: warnings.to_vec(),
    }
}

pub fn build_content(
    a2l: &A2lFile,
    module: &Module,
    file_path: Option<&str>,
    warnings: &[String],
) -> A2lContent {
    let asap2_version = a2l.asap2_version.as_ref().map(|v| A2lVersionInfo {
        major: v.version_no as u32,
        minor: v.upgrade_no as u32,
    });
    let xcp_if_data = extract_module_xcp_ifdata(&module.if_data);
    let xcp_events = xcp_if_data
        .as_ref()
        .map(|x| x.events.clone())
        .unwrap_or_default();
    let memory_segments = module
        .mod_par
        .as_ref()
        .map(|mp| {
            mp.memory_segment
                .iter()
                .map(convert_memory_segment)
                .collect()
        })
        .unwrap_or_default();

    A2lContent {
        file_path: file_path.map(|s| s.to_string()),
        asap2_version,
        project_name: a2l.project.name.clone(),
        project_description: a2l.project.long_identifier.clone(),
        module_name: module.get_name().to_string(),
        module_description: module.long_identifier.clone(),
        mod_common: module.mod_common.as_ref().map(convert_mod_common),
        measurements: module
            .measurement
            .iter()
            .map(|m| convert_measurement(module, m))
            .collect(),
        characteristics: module
            .characteristic
            .iter()
            .map(|c| convert_characteristic(module, c))
            .collect(),
        axis_pts: module
            .axis_pts
            .iter()
            .map(|ap| convert_axis_pts(module, ap))
            .collect(),
        compu_methods: module
            .compu_method
            .iter()
            .map(convert_compu_method)
            .collect(),
        compu_tabs: module.compu_tab.iter().map(convert_compu_tab).collect(),
        compu_vtabs: module.compu_vtab.iter().map(convert_compu_vtab).collect(),
        compu_vtab_ranges: module
            .compu_vtab_range
            .iter()
            .map(convert_compu_vtab_range)
            .collect(),
        record_layouts: module
            .record_layout
            .iter()
            .map(convert_record_layout)
            .collect(),
        groups: module.group.iter().map(convert_group).collect(),
        functions: module.function.iter().map(convert_function).collect(),
        memory_segments,
        xcp_events,
        xcp_if_data,
        warnings: warnings.to_vec(),
    }
}
