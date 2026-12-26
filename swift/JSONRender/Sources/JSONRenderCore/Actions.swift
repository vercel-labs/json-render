import Foundation

/// Resolves dynamic values in an action binding against a state model.
///
/// The renderer resolves each parameter with `resolveActionParam` first, which
/// also handles repeat scope. This function resolves anything still left, such
/// as `{ "$state": "/path" }` written directly in a spec.
public func resolveAction(
    _ binding: ActionBinding,
    stateModel: JSONValue,
    resolvedParams: [String: JSONValue]? = nil
) -> ResolvedAction {
    var params: [String: JSONValue] = resolvedParams ?? [:]
    if resolvedParams == nil, let bindingParams = binding.params {
        for (key, value) in bindingParams {
            params[key] = resolveDynamicValue(value, stateModel: stateModel) ?? .null
        }
    }

    var confirm = binding.confirm
    if let existing = confirm {
        confirm = ActionConfirm(
            title: interpolateState(existing.title, stateModel: stateModel),
            message: interpolateState(existing.message, stateModel: stateModel),
            confirmLabel: existing.confirmLabel,
            cancelLabel: existing.cancelLabel,
            variant: existing.variant
        )
    }

    return ResolvedAction(
        action: binding.action,
        params: params,
        confirm: confirm,
        onSuccess: binding.onSuccess,
        onError: binding.onError
    )
}

/// Resolves `{ "$state": "/path" }` and arrays or objects containing it.
public func resolveDynamicValue(_ value: DynamicValue, stateModel: JSONValue) -> JSONValue? {
    switch value {
    case .value(let value):
        return deepResolveDynamicValue(value, stateModel: stateModel)
    case .state(let path):
        return getByPath(stateModel, path)
    }
}

/// Resolves every `$state` expression in a JSON value, leaving other values
/// alone.
public func deepResolveDynamicValue(_ value: JSONValue, stateModel: JSONValue) -> JSONValue {
    switch value {
    case .object(let object):
        if let path = object["$state"]?.stringValue, object.count == 1 {
            return getByPath(stateModel, path) ?? .null
        }
        return .object(object.mapValues { deepResolveDynamicValue($0, stateModel: stateModel) })
    case .array(let values):
        return .array(values.map { deepResolveDynamicValue($0, stateModel: stateModel) })
    default:
        return value
    }
}

/// Resolves the `pushState` value, which also expands the `$id` token.
///
/// `"$id"` and `{ "$id": true }` become a generated unique ID, and
/// `{ "$state": "/path" }` reads state, the way the React action provider
/// resolves a pushed value. The core prompt tells models to use `"$id"` for
/// new list items.
public func deepResolvePushValue(_ value: JSONValue, stateModel: JSONValue) -> JSONValue {
    switch value {
    case .string("$id"):
        return .string(UniqueID.next())
    case .object(let object):
        if object.count == 1, let path = object["$state"]?.stringValue {
            return getByPath(stateModel, path) ?? .null
        }
        if object.count == 1, object["$id"] != nil {
            return .string(UniqueID.next())
        }
        return .object(object.mapValues { deepResolvePushValue($0, stateModel: stateModel) })
    case .array(let values):
        return .array(values.map { deepResolvePushValue($0, stateModel: stateModel) })
    default:
        return value
    }
}

/// IDs for `$id`, in the form the React renderer uses: the current time in
/// milliseconds plus a counter, so two IDs generated in the same millisecond
/// still differ.
enum UniqueID {
    private static let lock = NSLock()
    private static var counter = 0

    static func next() -> String {
        lock.lock()
        defer { lock.unlock() }
        counter += 1
        let milliseconds = Int(Date().timeIntervalSince1970 * 1000)
        return "\(milliseconds)-\(counter)"
    }
}

/// Interpolates `${path}` expressions in a title or message.
public func interpolateState(_ template: String, stateModel: JSONValue) -> String {
    interpolatePaths(template) { path in
        getByPath(stateModel, path)?.displayString ?? ""
    }
}

/// Runs a host callback on the main thread.
///
/// Action handlers run on the cooperative pool, so a host that updates SwiftUI
/// state from `navigate` would otherwise do it in the background.
func runOnMainThread(_ work: @escaping @Sendable () -> Void) {
    if Thread.isMainThread {
        work()
    } else {
        DispatchQueue.main.async(execute: work)
    }
}

/// An action binding with dynamic values resolved.
public struct ResolvedAction: Equatable, Sendable {
    public var action: String
    public var params: [String: JSONValue]
    public var confirm: ActionConfirm?
    public var onSuccess: ActionOnSuccess?
    public var onError: ActionOnError?

    public init(
        action: String,
        params: [String: JSONValue] = [:],
        confirm: ActionConfirm? = nil,
        onSuccess: ActionOnSuccess? = nil,
        onError: ActionOnError? = nil
    ) {
        self.action = action
        self.params = params
        self.confirm = confirm
        self.onSuccess = onSuccess
        self.onError = onError
    }
}

/// Host-supplied action handler. Handlers run after the built-in actions have
/// had their turn, so a host cannot accidentally shadow `setState`.
public typealias ActionHandler = @Sendable ([String: JSONValue]) async throws -> Void

/// The steps one chain of action dispatches may still run.
///
/// A chain starts at one dispatch and follows the chained steps in the
/// `onSuccess` and `onError` lists of the bindings it runs. A list can repeat
/// the same step thousands of times, and a watch reruns the list on every
/// state change, so each step draws from this budget and the chain stops once
/// it is spent.
///
/// A budget can also charge a bound its owner keeps, such as a watch tracker's
/// cascade budget, so one dispatch honors both limits. The own limit is checked
/// first, so an exhausted limit never spends an owner slot.
public final class ActionChainBudget: @unchecked Sendable {
    private let lock = NSLock()
    private var remaining: Int
    private var reportedExhausted = false
    /// Runs once, when the budget refuses its first step.
    private let onExhausted: (@Sendable () -> Void)?
    /// The bound the owner keeps for the whole chain. Each step has to fit it
    /// too.
    private let takeFromOwner: (@Sendable () -> Bool)?

    /// A budget that allows `limit` steps and, when `takeFromOwner` is set,
    /// charges each step to the owner's bound as well.
    public init(
        limit: Int,
        takeFromOwner: (@Sendable () -> Bool)? = nil,
        onExhausted: (@Sendable () -> Void)? = nil
    ) {
        self.remaining = max(0, limit)
        self.reportedExhausted = false
        self.onExhausted = onExhausted
        self.takeFromOwner = takeFromOwner
    }

    /// Takes one step from the budget and reports whether it may run.
    public func consume() -> Bool {
        lock.lock()
        guard remaining > 0 else {
            let report = !reportedExhausted
            reportedExhausted = true
            lock.unlock()
            // Report outside the lock: the handler logs and may call back in.
            if report {
                onExhausted?()
            }
            return false
        }
        remaining -= 1
        lock.unlock()
        // The owner's bound is checked without this lock, so an owner that
        // reports through its own logger cannot deadlock here. Refund the
        // reserved local slot if the owner rejects the step.
        if let takeFromOwner, !takeFromOwner() {
            lock.lock()
            remaining += 1
            lock.unlock()
            return false
        }
        return true
    }
}

/// Context for one action execution, mirroring core's `ActionExecutionContext`.
public struct ActionExecutionContext {
    public var action: ResolvedAction
    public var handler: ActionHandler
    public var setState: (String, JSONValue) -> Void
    public var navigate: ((String) -> Void)?
    /// Runs another action binding. A step that throws reaches the enclosing
    /// handler's `onError` steps, the way core's `executeAction` propagates.
    public var executeAction: ((ActionBinding) async throws -> Void)?
    /// The steps this execution may still run, including chained steps. Steps
    /// past the budget are skipped. Without a budget every step runs.
    public var chainSteps: ActionChainBudget?

    public init(
        action: ResolvedAction,
        handler: @escaping ActionHandler,
        setState: @escaping (String, JSONValue) -> Void,
        navigate: ((String) -> Void)? = nil,
        executeAction: ((ActionBinding) async throws -> Void)? = nil,
        chainSteps: ActionChainBudget? = nil
    ) {
        self.action = action
        self.handler = handler
        self.setState = setState
        self.navigate = navigate
        self.executeAction = executeAction
        self.chainSteps = chainSteps
    }

    /// Takes one step from the chain budget. Returns false when the chain has
    /// spent its budget and the step must not run.
    func takeChainStep() -> Bool {
        chainSteps?.consume() ?? true
    }
}

extension ActionOnSuccess {
    /// The ordered steps this handler runs, normalizing a single step and a
    /// list of steps the way core's `toSteps` does.
    public var steps: [ActionOnSuccessStep] {
        switch self {
        case .actionOnSuccessStep(let step):
            return [step]
        case .array(let steps):
            return steps
        }
    }
}

extension ActionOnError {
    /// The ordered steps this handler runs, normalizing a single step and a
    /// list of steps the way core's `toSteps` does.
    public var steps: [ActionOnErrorStep] {
        switch self {
        case .actionOnErrorStep(let step):
            return [step]
        case .array(let steps):
            return steps
        }
    }
}

/// Runs one success step: `navigate`, `set`, or a chained action.
func runOnSuccessStep(_ step: ActionOnSuccessStep, context: ActionExecutionContext) async throws {
    switch step {
    case .navigate(let path):
        context.navigate?(path)
    case .set(let values):
        for (path, value) in values {
            context.setState(path, value)
        }
    case .action(let chained):
        try await context.executeAction?(ActionBinding(action: chained.action, params: chained.params))
    }
}

/// Runs one error step, resolving a `$error.message` value to the thrown
/// error's message.
func runOnErrorStep(
    _ step: ActionOnErrorStep,
    error: Error,
    context: ActionExecutionContext
) async throws {
    switch step {
    case .set(let values):
        for (path, value) in values {
            let resolved: JSONValue
            if value == .string("$error.message") {
                resolved = .string(error.localizedDescription)
            } else {
                resolved = value
            }
            context.setState(path, resolved)
        }
    case .action(let chained):
        try await context.executeAction?(ActionBinding(action: chained.action, params: chained.params))
    }
}

/// Runs a handler and then its `onSuccess` or `onError` steps, in order.
///
/// A single step and a list of steps take the same path, matching core's
/// `toSteps`. A step that throws stops the remaining success steps and runs the
/// error steps; a throwing error step propagates. Errors are rethrown when the
/// binding has no `onError`, the same way core behaves.
///
/// Each step draws one unit from `context.chainSteps`, so a handler list that
/// repeats a step stops once the chain budget is spent instead of running the
/// whole list.
public func executeAction(_ context: ActionExecutionContext) async throws {
    do {
        try await context.handler(context.action.params)
        guard let onSuccess = context.action.onSuccess else { return }
        for step in onSuccess.steps {
            guard context.takeChainStep() else { return }
            try await runOnSuccessStep(step, context: context)
        }
    } catch {
        guard let onError = context.action.onError else { throw error }
        for step in onError.steps {
            guard context.takeChainStep() else { return }
            try await runOnErrorStep(step, error: error, context: context)
        }
    }
}

/// Executes action bindings against a state store and a handler table.
///
/// The built-in actions `setState`, `pushState`, and `removeState` run before
/// host handlers, matching the React action provider. Unknown actions warn and
/// do nothing so a spec that references an action the host has not registered
/// still renders.
public final class ActionDispatcher: @unchecked Sendable {
    public private(set) var handlers: [String: ActionHandler]
    public var navigate: ((String) -> Void)?
    /// Delivers `navigate` to the host. Actions run on the cooperative pool, so
    /// the default hops to the main thread before calling a host closure that
    /// may update UI. A host without a main loop can replace it.
    public var deliverToHost: (@Sendable (@escaping @Sendable () -> Void) -> Void) = { work in
        runOnMainThread(work)
    }
    /// Called when a binding carries a `confirm` block. Returning false cancels
    /// the action. When nil, the action runs without a prompt.
    public var requestConfirmation: ((ActionConfirm) async -> Bool)?
    /// Called before an action runs, for logging and devtools.
    public var onDispatch: ((ResolvedAction) -> Void)?
    /// The largest value an action may write to state, in the same byte measure
    /// the stream limits use.
    ///
    /// A `$template` can turn a small write into a large one, and a watch that
    /// writes the result back to the path it watches repeats that on every
    /// pass. The value a write would leave at the path is measured, so a list
    /// that keeps growing is refused once it reaches the limit. A write past
    /// the limit is dropped and warns, so the state cannot grow past it from a
    /// spec alone.
    public var maxStateWriteBytes = 4_000_000
    /// The most values an action may write to state.
    ///
    /// A tree of empty arrays or objects has almost no bytes, so a byte limit
    /// alone would let one double until the app runs out of memory.
    public var maxStateWriteNodes = 100_000
    /// The deepest nesting a state write may have. A value nested deeper is
    /// dropped with the byte limit's warning.
    public var maxStateWriteDepth = 100
    /// The most steps one dispatch may run, including the chained steps in the
    /// `onSuccess` and `onError` lists of the bindings it runs.
    ///
    /// A list can repeat the same step thousands of times, so an unbounded
    /// list would run all of them from one click or one watch pass.
    public var maxChainSteps = ActionDispatcher.defaultMaxChainSteps

    /// The default number of steps one dispatch may run.
    public static let defaultMaxChainSteps = 64

    private let store: StateStore

    public init(
        store: StateStore,
        handlers: [String: ActionHandler] = [:],
        navigate: ((String) -> Void)? = nil
    ) {
        self.store = store
        self.handlers = handlers
        self.navigate = navigate
    }

    /// Registers or replaces a handler.
    public func register(_ name: String, handler: @escaping ActionHandler) {
        handlers[name] = handler
    }

    /// Resolves and runs one binding.
    ///
    /// A failure the binding does not handle is logged, so a spec cannot
    /// unbalance the host.
    public func dispatch(_ binding: ActionBinding, resolvedParams: [String: JSONValue]? = nil) async {
        await dispatch(
            binding,
            resolvedParams: resolvedParams,
            chainSteps: makeChainBudget(for: binding.action)
        )
    }

    /// Resolves and runs one binding with a caller's chain budget, which lets a
    /// watch pass share its cascade budget with the steps the binding chains.
    func dispatch(
        _ binding: ActionBinding,
        resolvedParams: [String: JSONValue]? = nil,
        chainSteps: ActionChainBudget
    ) async {
        do {
            try await perform(binding, resolvedParams: resolvedParams, chainSteps: chainSteps)
        } catch {
            JSONRenderLog.warn("Action \"\(binding.action)\" failed: \(error.localizedDescription)")
        }
    }

    /// A budget for one dispatch of `action`, cut short when its handlers chain
    /// more steps than `maxChainSteps`.
    ///
    /// A watch pass passes its cascade budget as `takeFromOwner`, so the
    /// dispatch honors both limits.
    func makeChainBudget(
        for action: String,
        takeFromOwner: (@Sendable () -> Bool)? = nil
    ) -> ActionChainBudget {
        let limit = maxChainSteps
        return ActionChainBudget(
            limit: limit,
            takeFromOwner: takeFromOwner,
            onExhausted: {
                JSONRenderLog.warn(
                    "Stopped chained steps for action \"\(action)\" after \(limit) steps; the handlers keep chaining steps."
                )
            }
        )
    }

    /// Resolves and runs one binding, letting a failure reach the caller.
    ///
    /// Chained `onSuccess` and `onError` steps run through this path, so a step
    /// that throws stops the remaining success steps and hands the error to the
    /// enclosing `onError` handler.
    func perform(
        _ binding: ActionBinding,
        resolvedParams: [String: JSONValue]? = nil,
        chainSteps: ActionChainBudget? = nil
    ) async throws {
        let resolved = resolveAction(binding, stateModel: store.snapshot, resolvedParams: resolvedParams)

        if let confirm = resolved.confirm, let requestConfirmation {
            let accepted = await requestConfirmation(confirm)
            guard accepted else { return }
        }

        onDispatch?(resolved)
        try await runAction(resolved, chainSteps: chainSteps)
    }

    /// Runs an already resolved action. A failure the action does not handle is
    /// logged.
    public func run(_ resolved: ResolvedAction) async {
        do {
            try await runAction(resolved, chainSteps: makeChainBudget(for: resolved.action))
        } catch {
            JSONRenderLog.warn("Action \"\(resolved.action)\" failed: \(error.localizedDescription)")
        }
    }

    private func runAction(_ resolved: ResolvedAction, chainSteps: ActionChainBudget?) async throws {
        if runBuiltIn(resolved) { return }

        guard let handler = handlers[resolved.action] else {
            JSONRenderLog.warn("Unknown action: \"\(resolved.action)\"")
            return
        }

        let context = ActionExecutionContext(
            action: resolved,
            handler: handler,
            setState: { [weak self] path, value in
                self?.writeState(path, value)
            },
            navigate: navigate.map { navigate in
                { [deliver = self.deliverToHost] path in
                    deliver { navigate(path) }
                }
            },
            executeAction: { [weak self] binding in
                try await self?.perform(binding, chainSteps: chainSteps)
            },
            chainSteps: chainSteps
        )

        try await executeAction(context)
    }

    /// Whether a value fits the state write limits.
    ///
    /// The measure stops as soon as a limit is passed, so a value that
    /// resolves from a small spec form to something huge costs only the part
    /// the check had to read.
    private func stateValueFits(_ value: JSONValue) -> Bool {
        guard let size = measureJSONValue(
            value,
            maxDepth: maxStateWriteDepth,
            maxNodes: maxStateWriteNodes,
            maxBytes: maxStateWriteBytes
        ) else {
            return false
        }
        return size.nodes <= maxStateWriteNodes && size.bytes <= maxStateWriteBytes
    }

    /// Drops a value that does not fit and says so.
    private func stateWriteFits(_ value: JSONValue, path: String) -> Bool {
        guard stateValueFits(value) else {
            warnStateWriteDropped(path)
            return false
        }
        return true
    }

    private func warnStateWriteDropped(_ path: String) {
        JSONRenderLog.warn(
            "Dropped the state write to \"\(path)\": the value exceeds the state write limits of \(maxStateWriteBytes) bytes, \(maxStateWriteNodes) values at \(maxStateWriteDepth) levels."
        )
    }

    /// Writes a value, checking the value the write leaves in the container it
    /// lands in.
    ///
    /// A write to `/list/-` adds to an array, so the list it leaves is what is
    /// measured; a write to a member is measured as the value itself.
    private func writeState(_ path: String, _ value: JSONValue) {
        guard stateValueFits(value) else {
            warnStateWriteDropped(path)
            return
        }
        var rejected = false
        store.setIfFits(path, value) { checked in
            guard stateValueFits(checked) else {
                rejected = true
                return false
            }
            return true
        }
        if rejected { warnStateWriteDropped(path) }
    }

    /// Returns true when the action was one of the built-ins.
    private func runBuiltIn(_ resolved: ResolvedAction) -> Bool {
        switch resolved.action {
        case "setState":
            guard let statePath = resolved.params["statePath"]?.stringValue else { return true }
            writeState(statePath, resolved.params["value"] ?? .null)
            return true

        case "pushState":
            guard let statePath = resolved.params["statePath"]?.stringValue else { return true }
            let rawValue = resolved.params["value"] ?? .null
            // The spec form of a value can be much smaller than what it
            // resolves to, and resolving it can walk a lot of state, so refuse
            // an oversized form before resolving anything.
            guard stateWriteFits(rawValue, path: statePath) else { return true }
            let value = deepResolvePushValue(rawValue, stateModel: store.snapshot)
            guard stateWriteFits(value, path: statePath) else { return true }
            var dropped = false
            // The append is one step with the read, so a concurrent push from
            // another watch cannot overwrite it with a list built from the
            // value before this one.
            let appended = store.modify(statePath) { current in
                var array = current?.arrayValue ?? []
                array.append(value)
                let next = JSONValue.array(array)
                // The list as a whole is what grows, so a chain of pushes that
                // each fit is still refused once the list is over the limit.
                guard stateValueFits(next) else {
                    dropped = true
                    return nil
                }
                return next
            }
            if dropped { warnStateWriteDropped(statePath) }
            // The input is only cleared when the append happened: clearing it
            // after a dropped push would lose what the user typed.
            if appended, let clearPath = resolved.params["clearStatePath"]?.stringValue {
                store.set(clearPath, .string(""))
            }
            return true

        case "removeState":
            guard let statePath = resolved.params["statePath"]?.stringValue else { return true }
            guard let index = resolved.params["index"]?.intValue else { return true }
            // One step with the read, so a concurrent push is not lost when
            // the removal writes back the list it read.
            store.modify(statePath) { current in
                guard var array = current?.arrayValue, array.indices.contains(index) else {
                    return nil
                }
                array.remove(at: index)
                return .array(array)
            }
            return true

        default:
            return false
        }
    }
}
