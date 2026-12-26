import Foundation

/// Context for evaluating visibility conditions, mirroring core's
/// `VisibilityContext`.
public struct VisibilityContext: Sendable {
    /// The full state model.
    public var stateModel: JSONValue
    /// The current repeat item, when inside a repeat scope.
    public var repeatItem: JSONValue?
    /// The current repeat array index, when inside a repeat scope.
    public var repeatIndex: Int?
    /// Absolute state path of the current repeat item, e.g. `/todos/0`.
    public var repeatBasePath: String?
    /// Named functions for `$computed`.
    public var functions: [String: ComputedFunction]
    /// Custom directives by name.
    public var directives: [String: Directive]
    /// The shared budget condition expressions expand within, when a caller
    /// has one. The renderer sets it so conditions draw from the same budget
    /// as the props of the build.
    var expansionBudget: ResolutionBudget?

    public init(
        stateModel: JSONValue,
        repeatItem: JSONValue? = nil,
        repeatIndex: Int? = nil,
        repeatBasePath: String? = nil,
        functions: [String: ComputedFunction] = [:],
        directives: [String: Directive] = [:]
    ) {
        self.stateModel = stateModel
        self.repeatItem = repeatItem
        self.repeatIndex = repeatIndex
        self.repeatBasePath = repeatBasePath
        self.functions = functions
        self.directives = directives
    }

    public init(
        stateModel: [String: JSONValue],
        repeatItem: JSONValue? = nil,
        repeatIndex: Int? = nil,
        repeatBasePath: String? = nil,
        functions: [String: ComputedFunction] = [:],
        directives: [String: Directive] = [:]
    ) {
        self.init(
            stateModel: .object(stateModel),
            repeatItem: repeatItem,
            repeatIndex: repeatIndex,
            repeatBasePath: repeatBasePath,
            functions: functions,
            directives: directives
        )
    }

    /// The prop resolution context an expression in a condition resolves with.
    /// It shares this context's functions, directives, repeat base path, and
    /// expansion budget, so a condition cannot resolve outside the renderer's
    /// cumulative budget.
    func propResolutionContext() -> PropResolutionContext {
        var context = PropResolutionContext(
            visibility: self,
            repeatBasePath: repeatBasePath,
            functions: functions,
            directives: directives
        )
        context.expansionBudget = expansionBudget
        return context
    }
}

/// Evaluates a visibility condition. A missing condition is visible.
///
/// - `boolean` is the result.
/// - an array of single conditions is an implicit AND.
/// - `$and` and `$or` combine nested conditions.
/// - a single condition resolves its source and applies its operator, then
///   inverts the result when `not` is true.
public func evaluateVisibility(
    _ condition: VisibilityCondition?,
    _ context: VisibilityContext
) -> Bool {
    guard let condition else { return true }
    switch condition {
    case .bool(let value):
        return value
    case .singleCondition(let single):
        return evaluateCondition(single, context)
    case .array(let conditions):
        return conditions.allSatisfy { evaluateCondition($0, context) }
    case .andCondition(let group):
        return group.and.allSatisfy { evaluateVisibility($0, context) }
    case .orCondition(let group):
        return group.or.contains { evaluateVisibility($0, context) }
    }
}

/// Evaluates one condition against the context.
public func evaluateCondition(_ condition: SingleCondition, _ context: VisibilityContext) -> Bool {
    let value = conditionValue(condition, context)
    let result: Bool

    switch condition {
    case .stateCondition(let state):
        result = compare(value: value, eq: state.eq, neq: state.neq, gt: state.gt, gte: state.gte, lt: state.lt, lte: state.lte, not: state.not, context: context)
    case .itemCondition(let item):
        result = compare(value: value, eq: item.eq, neq: item.neq, gt: item.gt, gte: item.gte, lt: item.lt, lte: item.lte, not: item.not, context: context)
    case .indexCondition(let index):
        result = compare(value: value, eq: index.eq, neq: index.neq, gt: index.gt, gte: index.gte, lt: index.lt, lte: index.lte, not: index.not, context: context)
    case .valueCondition(let source):
        result = compare(value: value, eq: source.eq, neq: source.neq, gt: source.gt, gte: source.gte, lt: source.lt, lte: source.lte, not: source.not, context: context)
    }
    return result
}

private func compare(
    value: JSONValue?,
    eq: JSONValue?,
    neq: JSONValue?,
    gt: ComparisonValue?,
    gte: ComparisonValue?,
    lt: ComparisonValue?,
    lte: ComparisonValue?,
    not: Bool?,
    context: VisibilityContext
) -> Bool {
    var result: Bool
    if let eq {
        result = strictEquals(value, resolveComparisonValue(eq, context))
    } else if let neq {
        result = !strictEquals(value, resolveComparisonValue(neq, context))
    } else if let gt {
        result = compareNumbers(value, resolveComparisonValue(gt, context)) { $0 > $1 }
    } else if let gte {
        result = compareNumbers(value, resolveComparisonValue(gte, context)) { $0 >= $1 }
    } else if let lt {
        result = compareNumbers(value, resolveComparisonValue(lt, context)) { $0 < $1 }
    } else if let lte {
        result = compareNumbers(value, resolveComparisonValue(lte, context)) { $0 <= $1 }
    } else {
        result = value?.isTruthy ?? false
    }
    return not == true ? !result : result
}

/// Resolves the left-hand side of a condition.
func conditionValue(_ condition: SingleCondition, _ context: VisibilityContext) -> JSONValue? {
    switch condition {
    case .indexCondition:
        guard let index = context.repeatIndex else { return nil }
        return .number(Double(index))
    case .itemCondition(let item):
        guard let repeatItem = context.repeatItem else { return nil }
        if item.item.isEmpty { return repeatItem }
        return getByPath(repeatItem, item.item)
    case .stateCondition(let state):
        return getByPath(context.stateModel, state.state)
    case .valueCondition(let source):
        return resolvePropValue(source.value, context.propResolutionContext())
    }
}

/// Resolves an `eq` / `neq` operand. A `$state` reference and any other prop
/// expression resolve against the context; a literal keeps its identity so
/// `eq` compares it unchanged.
private func resolveComparisonValue(_ value: JSONValue, _ context: VisibilityContext) -> JSONValue? {
    if case .object(let object) = value {
        if let path = object["$state"]?.stringValue {
            return getByPath(context.stateModel, path)
        }
        if isPropExpression(object, directives: context.directives) {
            return resolvePropValue(value, context.propResolutionContext())
        }
    }
    return value
}

private func resolveComparisonValue(_ value: ComparisonValue, _ context: VisibilityContext) -> JSONValue? {
    switch value {
    case .number(let number): return .number(number)
    case .state(let path): return getByPath(context.stateModel, path)
    case .record(let record):
        guard isPropExpression(record, directives: context.directives) else {
            return .object(record)
        }
        return resolvePropValue(.object(record), context.propResolutionContext())
    }
}

private func compareNumbers(
    _ value: JSONValue?,
    _ rhs: JSONValue?,
    _ comparison: (Double, Double) -> Bool
) -> Bool {
    guard let lhs = value?.doubleValue, let rhs = rhs?.doubleValue else { return false }
    return comparison(lhs, rhs)
}

/// JavaScript `===` for JSON values. Objects and arrays are compared by
/// reference there, so two structurally equal containers are never equal here.
func strictEquals(_ lhs: JSONValue?, _ rhs: JSONValue?) -> Bool {
    switch (lhs, rhs) {
    case (.none, .none):
        return true
    case (.some(.null), .some(.null)):
        return true
    case (.some(.string(let lhs)), .some(.string(let rhs))):
        return lhs == rhs
    case (.some(.number(let lhs)), .some(.number(let rhs))):
        return lhs == rhs
    case (.some(.bool(let lhs)), .some(.bool(let rhs))):
        return lhs == rhs
    default:
        return false
    }
}

/// True when a `${name}` reference reads the repeat-item scope: a bare name
/// resolves against the current item first, while `${/path}` is absolute.
private func templateUsesItemScope(_ template: String) -> Bool {
    var remainder = Substring(template)
    while let start = remainder.range(of: "${") {
        let afterStart = remainder[start.upperBound...]
        guard let end = afterStart.firstIndex(of: "}") else { return false }
        let path = afterStart[..<end]
        if !path.isEmpty, !path.hasPrefix("/") { return true }
        remainder = afterStart[end...].dropFirst()
    }
    return false
}

/// True when a prop expression reads the repeat-item scope (`$item`, `$index`,
/// `$bindItem`, or an item-relative `${field}` template) where resolution
/// actually evaluates it.
///
/// Only the parts resolution visits are walked, in the same order
/// `resolvePropValue` dispatches on them: `$state` and `$bindState` return
/// before their other keys are read, `$computed` resolves `args`, `$cond`
/// evaluates its condition and one branch, and `$template` interpolates only
/// when no earlier shape matched. A plain object is resolved member by
/// member, so its values are walked.
func expressionUsesItemScope(
    _ value: JSONValue,
    directives: [String: Directive] = [:]
) -> Bool {
    switch value {
    case .array(let values):
        return values.contains { expressionUsesItemScope($0, directives: directives) }
    case .object(let object):
        // The checks below follow `resolveObjectExpression`'s dispatch order:
        // the first shape it recognizes decides the expression, so keys it
        // never reads cannot make the expression item-scoped.
        if object["$state"]?.stringValue != nil {
            return false
        }
        if object["$item"]?.stringValue != nil {
            return true
        }
        if object["$index"] == .bool(true) {
            return true
        }
        if object["$bindState"]?.stringValue != nil {
            return false
        }
        if object["$bindItem"]?.stringValue != nil {
            return true
        }
        if let condition = object["$cond"],
           let thenValue = object["$then"],
           let elseValue = object["$else"] {
            // The condition is walked as raw JSON: scope classification runs
            // before the condition is decoded, so it does not re-encode it
            // through `JSONEncoder` and `JSONDecoder`.
            return rawConditionUsesItemScope(condition, directives: directives)
                || expressionUsesItemScope(thenValue, directives: directives)
                || expressionUsesItemScope(elseValue, directives: directives)
        }
        if object["$computed"]?.stringValue != nil {
            guard let arguments = object["args"]?.objectValue else { return false }
            return arguments.values.contains {
                expressionUsesItemScope($0, directives: directives)
            }
        }
        if let template = object["$template"]?.stringValue {
            return templateUsesItemScope(template)
        }
        // Custom directives and plain literals both see their values
        // resolved, so walk them.
        return object.values.contains {
            expressionUsesItemScope($0, directives: directives)
        }
    case .string, .number, .bool, .null:
        return false
    }
}

/// True when a raw `$cond` value references the repeat-item scope.
///
/// Scope classification runs on spec JSON before the condition is decoded, so
/// this walks the value directly instead of re-encoding it through
/// `JSONEncoder` and `JSONDecoder` to get a `VisibilityCondition`. A condition
/// object names one source (`$item`, `$index`, `$value`, `$and`, `$or`) and
/// applies its operators, so only that source and the operands are walked.
private func rawConditionUsesItemScope(
    _ value: JSONValue,
    directives: [String: Directive]
) -> Bool {
    switch value {
    case .array(let conditions):
        return conditions.contains {
            rawConditionUsesItemScope($0, directives: directives)
        }
    case .object(let object):
        if object["$item"]?.stringValue != nil || object["$index"] == .bool(true) {
            return true
        }
        if let source = object["$value"],
           expressionUsesItemScope(source, directives: directives) {
            return true
        }
        if let group = object["$and"]?.arrayValue {
            return group.contains {
                rawConditionUsesItemScope($0, directives: directives)
            }
        }
        if let group = object["$or"]?.arrayValue {
            return group.contains {
                rawConditionUsesItemScope($0, directives: directives)
            }
        }
        return rawOperandsUseItemScope(object, directives: directives)
    case .string, .number, .bool, .null:
        return false
    }
}

/// True when one raw condition's comparison operand reads the item scope.
/// Ordering operands count only when they are prop expressions, matching
/// evaluation: a literal object keeps its identity and is never resolved.
private func rawOperandsUseItemScope(
    _ object: [String: JSONValue],
    directives: [String: Directive]
) -> Bool {
    if let eq = object["eq"], operandUsesItemScope(eq, directives: directives) {
        return true
    }
    if let neq = object["neq"], operandUsesItemScope(neq, directives: directives) {
        return true
    }
    for key in ["gt", "gte", "lt", "lte"] {
        guard let operand = object[key],
              case .object(let record) = operand,
              isPropExpression(record, directives: directives) else {
            continue
        }
        if expressionUsesItemScope(operand, directives: directives) {
            return true
        }
    }
    return false
}

/// True when an `eq` / `neq` operand is a prop expression that reads the item
/// scope. A literal operand is returned unchanged by evaluation, so it is
/// never item-scoped even when a nested value uses a `$` key.
private func operandUsesItemScope(
    _ value: JSONValue,
    directives: [String: Directive]
) -> Bool {
    guard case .object(let object) = value,
          isPropExpression(object, directives: directives) else {
        return false
    }
    return expressionUsesItemScope(value, directives: directives)
}

private func comparisonUsesItemScope(
    _ value: ComparisonValue?,
    directives: [String: Directive]
) -> Bool {
    guard let value else { return false }
    switch value {
    case .number, .state:
        return false
    case .record(let record):
        guard isPropExpression(record, directives: directives) else { return false }
        return expressionUsesItemScope(.object(record), directives: directives)
    }
}

private func operandsUseItemScope(
    eq: JSONValue?,
    neq: JSONValue?,
    gt: ComparisonValue?,
    gte: ComparisonValue?,
    lt: ComparisonValue?,
    lte: ComparisonValue?,
    directives: [String: Directive]
) -> Bool {
    if let eq, operandUsesItemScope(eq, directives: directives) { return true }
    if let neq, operandUsesItemScope(neq, directives: directives) { return true }
    return [gt, gte, lt, lte].contains {
        comparisonUsesItemScope($0, directives: directives)
    }
}

private func singleConditionUsesItemScope(
    _ condition: SingleCondition,
    directives: [String: Directive]
) -> Bool {
    switch condition {
    case .itemCondition, .indexCondition:
        return true
    case .stateCondition(let state):
        return operandsUseItemScope(
            eq: state.eq,
            neq: state.neq,
            gt: state.gt,
            gte: state.gte,
            lt: state.lt,
            lte: state.lte,
            directives: directives
        )
    case .valueCondition(let value):
        return expressionUsesItemScope(value.value, directives: directives)
            || operandsUseItemScope(
                eq: value.eq,
                neq: value.neq,
                gt: value.gt,
                gte: value.gte,
                lt: value.lt,
                lte: value.lte,
                directives: directives
            )
    }
}

/// True when a condition references the repeat-item scope (`$item` or
/// `$index`) anywhere in its tree, including inside a `$value` expression or a
/// comparison operand. Comparison operands count only when they are prop
/// expressions, matching evaluation: a literal object keeps its identity and
/// is never resolved.
public func conditionUsesItemScope(
    _ condition: VisibilityCondition?,
    directives: [String: Directive] = [:]
) -> Bool {
    guard let condition else { return false }
    switch condition {
    case .bool:
        return false
    case .singleCondition(let single):
        return singleConditionUsesItemScope(single, directives: directives)
    case .array(let conditions):
        return conditions.contains {
            singleConditionUsesItemScope($0, directives: directives)
        }
    case .andCondition(let group):
        return group.and.contains { conditionUsesItemScope($0, directives: directives) }
    case .orCondition(let group):
        return group.or.contains { conditionUsesItemScope($0, directives: directives) }
    }
}

/// Splits a repeat container's visible condition into a container gate and a
/// per-item filter, the way core's `splitRepeatVisibility` does. Top-level AND
/// structures partition cleanly. A single item-scoped condition or an `$or`
/// that mixes scopes becomes a per-item filter.
public func splitRepeatVisibility(
    _ condition: VisibilityCondition?,
    directives: [String: Directive] = [:]
) -> (
    container: VisibilityCondition?,
    itemFilter: VisibilityCondition?
) {
    guard let condition, conditionUsesItemScope(condition, directives: directives) else {
        return (condition, nil)
    }

    func partition(_ parts: [VisibilityCondition]) -> (VisibilityCondition?, VisibilityCondition?) {
        let container = parts.filter {
            !conditionUsesItemScope($0, directives: directives)
        }
        let items = parts.filter {
            conditionUsesItemScope($0, directives: directives)
        }
        return (
            container.isEmpty ? nil : .andCondition(AndCondition(and: container)),
            items.isEmpty ? nil : .andCondition(AndCondition(and: items))
        )
    }

    switch condition {
    case .array(let conditions):
        return partition(conditions.map { .singleCondition($0) })
    case .andCondition(let group):
        return partition(group.and)
    default:
        return (nil, condition)
    }
}
