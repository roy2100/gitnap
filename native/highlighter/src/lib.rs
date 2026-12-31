use std::path::Path;
use std::slice;
use std::str;
use std::sync::OnceLock;

use syntect::parsing::{ParseState, Scope, ScopeStack, SyntaxReference, SyntaxSet};
use syntect::util::LinesWithEndings;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct GitNapSpan {
    pub start: u32,
    pub len: u32,
    pub cls: u8,
}

#[repr(C)]
pub struct GitNapSpanBuf {
    pub ptr: *mut GitNapSpan,
    pub len: usize,
    pub cap: usize,
}

const CLS_PLAIN: u8 = 0;
const CLS_COMMENT: u8 = 1;
const CLS_KEYWORD: u8 = 2;
const CLS_TYPE: u8 = 3;
const CLS_FUNCTION: u8 = 4;
const CLS_DECORATOR: u8 = 5;
const CLS_STRING: u8 = 6;
const CLS_NUMBER: u8 = 7;
const CLS_TAG: u8 = 8;
const CLS_ATTR: u8 = 9;
const CLS_PROPERTY: u8 = 10;
const CLS_OPERATOR: u8 = 11;

struct ScopeMatchers {
    comment: Scope,
    string: Scope,
    punct_string: Scope,
    const_num: Scope,
    const_lang: Scope,
    const_char: Scope,
    kw_operator: Scope,
    keyword: Scope,
    storage: Scope,
    entity_func: Scope,
    support_func: Scope,
    var_func: Scope,
    entity_type: Scope,
    entity_class: Scope,
    entity_struct: Scope,
    entity_iface: Scope,
    entity_enum: Scope,
    support_type: Scope,
    support_class: Scope,
    entity_tag: Scope,
    entity_attr: Scope,
    meta_annotation: Scope,
    meta_preproc: Scope,
    entity_decorator: Scope,
    var_property: Scope,
    var_member: Scope,
    support_const: Scope,
    const_other: Scope,
}

impl ScopeMatchers {
    fn new() -> Self {
        let s = |name: &str| Scope::new(name).expect("valid scope");
        Self {
            comment: s("comment"),
            string: s("string"),
            punct_string: s("punctuation.definition.string"),
            const_num: s("constant.numeric"),
            const_lang: s("constant.language"),
            const_char: s("constant.character"),
            kw_operator: s("keyword.operator"),
            keyword: s("keyword"),
            storage: s("storage"),
            entity_func: s("entity.name.function"),
            support_func: s("support.function"),
            var_func: s("variable.function"),
            entity_type: s("entity.name.type"),
            entity_class: s("entity.name.class"),
            entity_struct: s("entity.name.struct"),
            entity_iface: s("entity.name.interface"),
            entity_enum: s("entity.name.enum"),
            support_type: s("support.type"),
            support_class: s("support.class"),
            entity_tag: s("entity.name.tag"),
            entity_attr: s("entity.other.attribute-name"),
            meta_annotation: s("meta.annotation"),
            meta_preproc: s("meta.preprocessor"),
            entity_decorator: s("entity.name.decorator"),
            var_property: s("variable.other.property"),
            var_member: s("variable.other.member"),
            support_const: s("support.constant"),
            const_other: s("constant.other"),
        }
    }

    #[inline]
    fn classify(&self, stack: &ScopeStack) -> u8 {
        // Walk from innermost (most specific) scope outward.
        for scope in stack.as_slice().iter().rev() {
            if self.comment.is_prefix_of(*scope) {
                return CLS_COMMENT;
            }
            if self.string.is_prefix_of(*scope) || self.punct_string.is_prefix_of(*scope) {
                return CLS_STRING;
            }
            if self.const_num.is_prefix_of(*scope)
                || self.const_lang.is_prefix_of(*scope)
                || self.const_char.is_prefix_of(*scope)
            {
                return CLS_NUMBER;
            }
            if self.entity_tag.is_prefix_of(*scope) {
                return CLS_TAG;
            }
            if self.entity_attr.is_prefix_of(*scope) {
                return CLS_ATTR;
            }
            if self.entity_func.is_prefix_of(*scope)
                || self.support_func.is_prefix_of(*scope)
                || self.var_func.is_prefix_of(*scope)
            {
                return CLS_FUNCTION;
            }
            if self.entity_type.is_prefix_of(*scope)
                || self.entity_class.is_prefix_of(*scope)
                || self.entity_struct.is_prefix_of(*scope)
                || self.entity_iface.is_prefix_of(*scope)
                || self.entity_enum.is_prefix_of(*scope)
                || self.support_type.is_prefix_of(*scope)
                || self.support_class.is_prefix_of(*scope)
            {
                return CLS_TYPE;
            }
            if self.entity_decorator.is_prefix_of(*scope)
                || self.meta_annotation.is_prefix_of(*scope)
                || self.meta_preproc.is_prefix_of(*scope)
            {
                return CLS_DECORATOR;
            }
            if self.kw_operator.is_prefix_of(*scope) {
                return CLS_OPERATOR;
            }
            if self.keyword.is_prefix_of(*scope) || self.storage.is_prefix_of(*scope) {
                return CLS_KEYWORD;
            }
            if self.var_property.is_prefix_of(*scope)
                || self.var_member.is_prefix_of(*scope)
                || self.support_const.is_prefix_of(*scope)
                || self.const_other.is_prefix_of(*scope)
            {
                return CLS_PROPERTY;
            }
        }
        CLS_PLAIN
    }
}

fn syntax_set() -> &'static SyntaxSet {
    static SS: OnceLock<SyntaxSet> = OnceLock::new();
    SS.get_or_init(two_face::syntax::extra_newlines)
}

fn matchers() -> &'static ScopeMatchers {
    static M: OnceLock<ScopeMatchers> = OnceLock::new();
    M.get_or_init(ScopeMatchers::new)
}

fn resolve_syntax<'a>(ss: &'a SyntaxSet, file_path: &str) -> Option<&'a SyntaxReference> {
    if file_path.is_empty() {
        return None;
    }
    let path = Path::new(file_path);
    let base = path.file_name()?.to_str()?;
    let lower = base.to_ascii_lowercase();

    if lower == "go.mod" || lower == "go.sum" {
        return None;
    }
    if lower == "dockerfile" || lower.starts_with("dockerfile.") {
        return ss.find_syntax_by_name("Dockerfile");
    }
    if lower == "makefile" || lower == "gnumakefile" {
        return ss.find_syntax_by_name("Makefile");
    }

    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        let ext_lower = ext.to_ascii_lowercase();
        let override_ext = match ext_lower.as_str() {
            "mts" | "cts" => Some("ts"),
            "mjs" | "cjs" => Some("js"),
            "jsonc" => Some("json"),
            "mdx" => Some("md"),
            "plist" | "svg" => Some("xml"),
            "zsh" => Some("sh"),
            _ => None,
        };
        if let Some(mapped) = override_ext {
            if let Some(syn) = ss.find_syntax_by_extension(mapped) {
                return Some(syn);
            }
        }
        if let Some(syn) = ss.find_syntax_by_extension(&ext_lower) {
            return Some(syn);
        }
    }

    ss.find_syntax_by_token(&lower)
}

fn empty_buf() -> GitNapSpanBuf {
    GitNapSpanBuf {
        ptr: std::ptr::null_mut(),
        len: 0,
        cap: 0,
    }
}

unsafe fn slice_to_str<'a>(ptr: *const u8, len: usize) -> Option<&'a str> {
    if len == 0 {
        return Some("");
    }
    if ptr.is_null() {
        return None;
    }
    str::from_utf8(slice::from_raw_parts(ptr, len)).ok()
}

#[no_mangle]
pub extern "C" fn gitnap_hl_supports(path_ptr: *const u8, path_len: usize) -> i32 {
    let Some(path) = (unsafe { slice_to_str(path_ptr, path_len) }) else {
        return 0;
    };
    if resolve_syntax(syntax_set(), path).is_some() {
        1
    } else {
        0
    }
}

#[no_mangle]
pub extern "C" fn gitnap_hl_highlight(
    path_ptr: *const u8,
    path_len: usize,
    src_ptr: *const u8,
    src_len: usize,
    max_spans: usize,
) -> GitNapSpanBuf {
    let Some(path) = (unsafe { slice_to_str(path_ptr, path_len) }) else {
        return empty_buf();
    };
    let Some(src) = (unsafe { slice_to_str(src_ptr, src_len) }) else {
        return empty_buf();
    };
    if src.is_empty() || src.len() > (u32::MAX as usize) {
        return empty_buf();
    }

    let ss = syntax_set();
    let Some(syntax) = resolve_syntax(ss, path) else {
        return empty_buf();
    };
    let m = matchers();

    let mut state = ParseState::new(syntax);
    let mut stack = ScopeStack::new();
    let mut out: Vec<GitNapSpan> = Vec::with_capacity((src.len() / 16).min(max_spans.max(64)));

    let mut line_base: usize = 0;

    for line in LinesWithEndings::from(src) {
        let line_len = line.len();
        let content_len = line.strip_suffix('\n').map_or(line_len, |s| s.len());

        let Ok(ops) = state.parse_line(line, ss) else {
            return empty_buf();
        };

        let mut pos: usize = 0;
        let line_start_out = out.len();

        for (op_pos, op) in ops {
            let end = op_pos.min(content_len);
            if end > pos {
                let cls = m.classify(&stack);
                if cls != CLS_PLAIN {
                    let seg_start = (line_base + pos) as u32;
                    let seg_len = (end - pos) as u32;
                    if out.len() > line_start_out {
                        let last = out.last_mut().unwrap();
                        if last.cls == cls && last.start + last.len == seg_start {
                            last.len += seg_len;
                        } else {
                            if out.len() >= max_spans {
                                return empty_buf();
                            }
                            out.push(GitNapSpan {
                                start: seg_start,
                                len: seg_len,
                                cls,
                            });
                        }
                    } else {
                        if out.len() >= max_spans {
                            return empty_buf();
                        }
                        out.push(GitNapSpan {
                            start: seg_start,
                            len: seg_len,
                            cls,
                        });
                    }
                }
                pos = end;
            }
            let _ = stack.apply(&op);
        }

        if content_len > pos {
            let cls = m.classify(&stack);
            if cls != CLS_PLAIN {
                let seg_start = (line_base + pos) as u32;
                let seg_len = (content_len - pos) as u32;
                if out.len() > line_start_out {
                    let last = out.last_mut().unwrap();
                    if last.cls == cls && last.start + last.len == seg_start {
                        last.len += seg_len;
                    } else {
                        if out.len() >= max_spans {
                            return empty_buf();
                        }
                        out.push(GitNapSpan {
                            start: seg_start,
                            len: seg_len,
                            cls,
                        });
                    }
                } else {
                    if out.len() >= max_spans {
                        return empty_buf();
                    }
                    out.push(GitNapSpan {
                        start: seg_start,
                        len: seg_len,
                        cls,
                    });
                }
            }
        }

        line_base += line_len;
    }

    if out.is_empty() {
        return empty_buf();
    }

    let len = out.len();
    let cap = out.capacity();
    let ptr = out.as_mut_ptr();
    std::mem::forget(out);
    GitNapSpanBuf { ptr, len, cap }
}

#[no_mangle]
pub extern "C" fn gitnap_hl_free(buf: GitNapSpanBuf) {
    if !buf.ptr.is_null() && buf.cap > 0 {
        unsafe {
            let _ = Vec::from_raw_parts(buf.ptr, buf.len, buf.cap);
        }
    }
}
