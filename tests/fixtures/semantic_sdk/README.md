# Python SDK re-export fixture (CIB-67)

A small synthetic package, `py/sdkpkg/` plus the consumer `py/app.py`, modelled on how Python SDKs re-export names:
`__init__.py` re-exports from submodules, `TYPE_CHECKING`-only imports, import aliases, lazy loading through a
module-level `__getattr__` with a `_LAZY` name-to-submodule dict and `importlib.import_module`, `__all__` lists
(strings that name symbols and strings that do not), `getattr(mod, "name")` and registry strings, exception classes
with `raise` / `except (A, B) as e` references, and an unresolved third-party import (`httpx`, not installed).
Same-name locals, class attributes and strings that are NOT the symbol are included on purpose: not every
same-name occurrence is a usage and not every string is irrelevant.

Dynamic behaviour is never executed. The files are labelled data for a future analyzer; no analyzer has been run on
them (the Python engine is undecided), so every accuracy claim about them is NOT_VERIFIED.

## Label files

`labels.json` has the `score.py` format (`symbols`, with `refs`, `optional_refs`, `alias_refs`; split `dev`) so
`score.validate_labels` accepts it, plus a top-level `sites` list that gives every labelled site a class and an
expected state. `score.py` ignores `sites`. Labels were written by hand from the Python semantics and ADR-0004; they are
never edited to favour an implementation (correction policy: `docs/discovery/CORRECTIONS.md`, PROTOCOL.md A9/A10/A12).
The fixture lives beside, not inside, `tests/fixtures/semantic/` so the pinned counts of that corpus are unchanged.

## Classes (what the scorer does with a site)

| Class | `labels.json` mapping | Meaning |
| --- | --- | --- |
| target | `refs` (required usage; DEFINITION and usage queried), or `alias_refs` when kind is `alias` (A9: definition must resolve THROUGH the alias; neutral for find-usages) | a real semantic usage of the symbol |
| optional | `optional_refs` (neutral for find-usages) | a real or dynamic relation whose reporting is analyzer-defined: constructor sites (A10, A12: default target is the class), dynamic strings, forward-reference strings, lazily bound names |
| not_target | not in any list | same text but not the symbol (other symbol, local, attribute, plain string, module name, external module); an analyzer reporting one for the symbol is a false positive |

## Expected states (what a correct analyzer outcome looks like at the site)

| State | Expected outcome |
| --- | --- |
| resolved | one definition, the symbol's declaration (for `alias` and `import_via_reexport` sites, through the chain to the original class) |
| ambiguous | several candidates are legitimate (every candidate must be right) or abstention; a single wrong answer is an error |
| partial | reserved for string forward references (`"Gadget"`): resolvable only by reading the string as an annotation; a correct answer or abstention are both acceptable |
| unresolved | no in-repo target (dynamic access, lazily bound name, third-party module, name that is bound nowhere): abstention is correct (ADR-0004 rows "Dynamic access" and "Missing dependency"); reporting an in-repo target for a not_target site is wrong |

The `state` column documents the expected analyzer outcome, it is not scored by `score.py`. A `not_target` site with
state `resolved` resolves to a different symbol (for example the local `Widget`).

## Symbols

| Symbol id | Definition |
| --- | --- |
| `py.sdk.ApiError` | `py/sdkpkg/errors.py:8` `ApiError` |
| `py.sdk.TimeoutErr` | `py/sdkpkg/errors.py:18` `TimeoutErr` |
| `py.sdk.SdkError` | `py/sdkpkg/errors.py:4` `SdkError` |
| `py.sdk.Widget` | `py/sdkpkg/models.py:4` `Widget` |
| `py.sdk.Gadget` | `py/sdkpkg/gadgets.py:4` `Gadget` |
| `py.sdk.Client` | `py/sdkpkg/client.py:18` `Client` |
| `py.sdk.RateLimitError` | `py/sdkpkg/errors.py:14` `RateLimitError` |
| `py.sdk.make_widget` | `py/sdkpkg/models.py:11` `make_widget` |
| `py.sdk.legacy.ApiError` | `py/sdkpkg/legacy.py:4` `ApiError` |
| `py.sdk.httpx_Response` | `py/sdkpkg/client.py:5` `Response` |

`py.sdk.httpx_Response` follows the existing `py.missing.thing` convention: the definition is the import binding of an
uninstalled third-party name; abstention is the intended product behaviour (ADR-0004), the label accepts the binding too.
Other `httpx` tokens are not symbols of the snapshot and are not labelled except the `not_target` site below.

## Sites

`kind` values: `import`, `import_via_reexport`, `import_type_checking`, `alias`, `base_class`, `except_tuple`,
`annotation`, `constructor` (the `constructor_sites` of A10), `all_string`, `lazy_key`, `import_lazy`, `call_lazy`,
`getattr_string`, `forward_ref_string`, `module_attribute`, `alias_two_bindings`, `registry_key`, `message_text`,
`module_name_string`, `unbound_name_string`, `same_name_local`, `same_name_attribute`, `external_import_use`,
`external_module`. Positions are `file:line` with the token and its occurrence index (`#n`) on that line.

| Site | Symbol | Location | Token | Class | Expected state | Kind | Why |
| --- | --- | --- | --- | --- | --- | --- | --- |
| s01 | `py.sdk.ApiError` | `sdkpkg/errors.py:14` | `ApiError`#0 | target | resolved | base_class | subclass base list |
| s02 | `py.sdk.ApiError` | `sdkpkg/__init__.py:6` | `ApiError`#0 | target | resolved | import | import specifier in package __init__ (re-export) |
| s03 | `py.sdk.ApiError` | `sdkpkg/__init__.py:13` | `ApiError`#0 | target | resolved | all_string | __all__ entry names a bound symbol (labelled exception, ADR-0004 display rules) |
| s04 | `py.sdk.ApiError` | `sdkpkg/client.py:7` | `ApiError`#0 | target | resolved | import | import specifier in client.py |
| s05 | `py.sdk.ApiError` | `sdkpkg/client.py:28` | `ApiError`#0 | optional | resolved | constructor | raise ApiError(...) constructor site: neutral, default target is the class (A10, A12) |
| s06 | `py.sdk.ApiError` | `app.py:3` | `ApiError`#0 | target | resolved | import_via_reexport | from sdkpkg import ApiError must resolve through the __init__ re-export to errors.py |
| s07 | `py.sdk.ApiError` | `app.py:5` | `ApiError`#0 | target | resolved | import | import specifier before an alias |
| s08 | `py.sdk.ApiError` | `app.py:5` | `_ApiError`#0 | target | resolved | alias | alias token _ApiError must resolve through to the original class (A9) |
| s09 | `py.sdk.ApiError` | `app.py:33` | `_ApiError`#0 | target | resolved | alias | later use of the alias in isinstance |
| s10 | `py.sdk.ApiError` | `app.py:24` | `ApiError`#0 | target | resolved | except_tuple | except (ApiError, TimeoutErr) as e |
| s11 | `-` | `app.py:13` | `ApiError`#0 | not_target | unresolved | registry_key | string key of a dispatch table, not tied to the class |
| s12 | `-` | `app.py:17` | `ApiError`#0 | not_target | unresolved | message_text | text inside an f-string |
| s13 | `py.sdk.TimeoutErr` | `sdkpkg/__init__.py:6` | `TimeoutErr`#0 | target | resolved | import | import specifier in package __init__ |
| s14 | `py.sdk.TimeoutErr` | `sdkpkg/__init__.py:13` | `TimeoutErr`#0 | target | resolved | all_string | __all__ entry |
| s15 | `py.sdk.TimeoutErr` | `sdkpkg/client.py:7` | `TimeoutErr`#0 | target | resolved | import | import specifier in client.py |
| s16 | `py.sdk.TimeoutErr` | `sdkpkg/client.py:26` | `TimeoutErr`#0 | optional | resolved | constructor | raise TimeoutErr(path) constructor site (neutral) |
| s17 | `py.sdk.TimeoutErr` | `app.py:3` | `TimeoutErr`#0 | target | resolved | import_via_reexport | from sdkpkg import ... TimeoutErr through the re-export |
| s18 | `py.sdk.TimeoutErr` | `app.py:24` | `TimeoutErr`#0 | target | resolved | except_tuple | second member of the except tuple |
| s19 | `py.sdk.TimeoutErr` | `app.py:37` | `TimeoutErr`#0 | optional | unresolved | getattr_string | getattr(errors, "TimeoutErr"): dynamic, never executed; abstaining is correct, reporting is tolerated |
| s20 | `-` | `sdkpkg/client.py:15` | `TimeoutErr`#0 | not_target | resolved | same_name_attribute | class attribute Options.TimeoutErr = 30, a different symbol |
| s21 | `-` | `sdkpkg/client.py:24` | `TimeoutErr`#0 | not_target | resolved | same_name_attribute | attribute read self.options.TimeoutErr, resolves to the class attribute |
| s22 | `-` | `app.py:13` | `TimeoutErr`#0 | not_target | unresolved | registry_key | string key of a dispatch table |
| s23 | `py.sdk.SdkError` | `sdkpkg/errors.py:8` | `SdkError`#0 | target | resolved | base_class | base of ApiError |
| s24 | `py.sdk.SdkError` | `sdkpkg/errors.py:18` | `SdkError`#0 | target | resolved | base_class | base of TimeoutErr |
| s25 | `py.sdk.SdkError` | `sdkpkg/__init__.py:7` | `SdkError`#0 | target | resolved | import | import specifier before an alias |
| s26 | `py.sdk.SdkError` | `sdkpkg/__init__.py:7` | `_SdkError`#0 | target | resolved | alias | alias token _SdkError (A9) |
| s27 | `py.sdk.SdkError` | `sdkpkg/__init__.py:18` | `_SdkError`#0 | target | resolved | alias | later use of the alias: BaseError = _SdkError |
| s28 | `py.sdk.Widget` | `sdkpkg/__init__.py:11` | `Widget`#0 | target | resolved | import_type_checking | TYPE_CHECKING-only import specifier (static analysis sees it; runtime does not) |
| s29 | `py.sdk.Widget` | `sdkpkg/__init__.py:13` | `Widget`#0 | target | resolved | all_string | __all__ entry whose name is only bound under TYPE_CHECKING |
| s30 | `py.sdk.Widget` | `sdkpkg/client.py:8` | `Widget`#0 | target | resolved | import | import specifier in client.py |
| s31 | `py.sdk.Widget` | `sdkpkg/client.py:31` | `Widget`#0 | target | resolved | annotation | return annotation -> Widget |
| s32 | `py.sdk.Widget` | `sdkpkg/client.py:32` | `Widget`#0 | optional | resolved | constructor | Widget() in Client.widget (neutral) |
| s33 | `py.sdk.Widget` | `sdkpkg/models.py:12` | `Widget`#0 | optional | resolved | constructor | Widget() in make_widget (neutral) |
| s34 | `py.sdk.Widget` | `app.py:41` | `Widget`#0 | target | resolved | module_attribute | sdkpkg.Widget: statically bound by the TYPE_CHECKING import, same rule as s28 |
| s35 | `-` | `app.py:45` | `Widget`#0 | not_target | resolved | same_name_local | local variable Widget = 'plain text' is not the class |
| s36 | `-` | `app.py:46` | `Widget`#0 | not_target | resolved | same_name_local | read of the same local |
| s37 | `py.sdk.Gadget` | `sdkpkg/__init__.py:10` | `Gadget`#0 | target | resolved | import_type_checking | TYPE_CHECKING import in the package __init__ |
| s38 | `py.sdk.Gadget` | `sdkpkg/__init__.py:13` | `Gadget`#0 | target | resolved | all_string | __all__ entry |
| s39 | `py.sdk.Gadget` | `sdkpkg/client.py:11` | `Gadget`#0 | target | resolved | import_type_checking | TYPE_CHECKING import in client.py |
| s40 | `py.sdk.Gadget` | `sdkpkg/client.py:34` | `Gadget`#0 | optional | partial | forward_ref_string | return annotation "Gadget" (string forward reference) |
| s41 | `py.sdk.Gadget` | `sdkpkg/__init__.py:16` | `Gadget`#0 | optional | unresolved | lazy_key | _LAZY key naming the class; the loader is dynamic and never executed |
| s42 | `-` | `sdkpkg/__init__.py:16` | `gadgets`#0 | not_target | unresolved | module_name_string | _LAZY value is a module name, not a symbol |
| s43 | `py.sdk.Client` | `sdkpkg/__init__.py:5` | `Client`#0 | target | resolved | import | import specifier in package __init__ |
| s44 | `py.sdk.Client` | `sdkpkg/__init__.py:13` | `Client`#0 | target | resolved | all_string | __all__ entry |
| s45 | `py.sdk.Client` | `app.py:3` | `Client`#0 | target | resolved | import_via_reexport | from sdkpkg import Client through the re-export |
| s46 | `py.sdk.Client` | `app.py:21` | `Client`#0 | optional | resolved | constructor | Client() in app.run (neutral) |
| s47 | `py.sdk.make_widget` | `sdkpkg/__init__.py:13` | `make_widget`#0 | optional | unresolved | all_string | __all__ entry for a name that is bound only lazily through __getattr__ |
| s48 | `py.sdk.make_widget` | `sdkpkg/__init__.py:16` | `make_widget`#0 | optional | unresolved | lazy_key | _LAZY key |
| s49 | `py.sdk.make_widget` | `app.py:3` | `make_widget`#0 | optional | unresolved | import_lazy | from sdkpkg import make_widget: bound only by module __getattr__; abstaining is correct |
| s50 | `py.sdk.make_widget` | `app.py:50` | `make_widget`#0 | optional | unresolved | call_lazy | call of the lazily bound function |
| s51 | `-` | `sdkpkg/__init__.py:16` | `models`#0 | not_target | unresolved | module_name_string | _LAZY value 'models' is a module name |
| s52 | `-` | `sdkpkg/__init__.py:13` | `version`#0 | not_target | unresolved | unbound_name_string | __all__ entry 'version' names nothing in this package |
| s53 | `py.sdk.legacy.ApiError` | `app.py:6` | `ApiError`#0 | target | resolved | import | import specifier of the legacy class (must not merge with sdk ApiError) |
| s54 | `py.sdk.legacy.ApiError` | `app.py:6` | `LegacyApiError`#0 | target | resolved | alias | alias LegacyApiError (A9) |
| s55 | `py.sdk.legacy.ApiError` | `app.py:28` | `LegacyApiError`#0 | target | resolved | alias | later use of the alias in except |
| s56 | `py.sdk.RateLimitError` | `app.py:9` | `RateLimitError`#0 | target | resolved | import | import specifier before a conditionally bound alias |
| s57 | `py.sdk.RateLimitError` | `app.py:9` | `Limit`#0 | target | resolved | alias | alias token Limit at its import |
| s58 | `py.sdk.RateLimitError` | `app.py:26` | `Limit`#0 | optional | ambiguous | alias_two_bindings | except Limit: Limit is bound twice (RateLimitError or builtin Exception), so several candidates or abstention are correct, a single wrong one is not |
| s59 | `-` | `app.py:11` | `Limit`#0 | not_target | resolved | same_name_local | Limit = Exception rebinding is the builtin, not RateLimitError |
| s60 | `py.sdk.httpx_Response` | `sdkpkg/client.py:22` | `Response`#0 | target | unresolved | external_import_use | annotation use of an import from an uninstalled third-party package; abstain (ADR-0004 missing dependency row) |
| s61 | `-` | `sdkpkg/client.py:24` | `httpx`#0 | not_target | unresolved | external_module | httpx is outside the snapshot: no in-repo target |

## Counts (labels, not accuracy)

10 symbols, 61 sites: 36 target (refs plus alias_refs), 13 optional, 12 not_target. No analyzer accuracy is claimed (NOT_VERIFIED).

## Binding rule and scoring notes

- Statically bound (including `TYPE_CHECKING`-only imports and re-exports) means target / resolved. Bound only through the dynamic module `__getattr__` means optional / unresolved. `partial` is reserved for forward-reference strings.
- `py.sdk.make_widget` is neutral by design: all its sites are optional, so it adds nothing to the definition or recall denominators.
- `__all__` string entries are required refs, but a click on the string does not navigate (ADR-0004 display rules), so abstention there counts as `def_unresolved`, not wrong.
- The required refs with expected abstention (s60, and the file-level `httpx` handling) follow the `py.missing.thing` convention: abstention scores as unresolved, an in-repo guess is wrong; the label also accepts the import binding, a scoring asymmetry kept for consistency.
