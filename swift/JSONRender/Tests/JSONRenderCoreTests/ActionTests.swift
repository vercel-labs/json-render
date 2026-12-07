import XCTest
@testable import JSONRenderCore

/// Thread-safe box for values written from action handlers.
final class Box<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var storage: Value

    init(_ value: Value) {
        self.storage = value
    }

    var value: Value {
        get {
            lock.lock()
            defer { lock.unlock() }
            return storage
        }
        set {
            lock.lock()
            storage = newValue
            lock.unlock()
        }
    }
}

final class ActionTests: XCTestCase {
    private func makeDispatcher(
        handlers: [String: ActionHandler] = [:],
        navigate: ((String) -> Void)? = nil,
        state: [String: JSONValue] = [:]
    ) -> (ActionDispatcher, StateStore) {
        let store = StateStore(state)
        return (ActionDispatcher(store: store, handlers: handlers, navigate: navigate), store)
    }

    func testSetState() async {
        let (dispatcher, store) = makeDispatcher()
        let binding = ActionBinding(
            action: "setState",
            params: [
                "statePath": .value(.string("/count")),
                "value": .value(.number(3)),
            ]
        )
        await dispatcher.dispatch(binding)
        XCTAssertEqual(store.get("/count"), .number(3))
    }

    func testPushStateResolvesNestedStateAndClearsInput() async {
        let (dispatcher, store) = makeDispatcher(state: [
            "draft": .string("Buy milk"),
            "todos": .array([]),
        ])
        let binding = ActionBinding(
            action: "pushState",
            params: [
                "statePath": .value(.string("/todos")),
                "value": .value(.object(["title": .object(["$state": "/draft"])])),
                "clearStatePath": .value(.string("/draft")),
            ]
        )
        await dispatcher.dispatch(binding)
        XCTAssertEqual(store.get("/todos"), .array([.object(["title": .string("Buy milk")])]))
        XCTAssertEqual(store.get("/draft"), .string(""))
    }

    func testRemoveState() async {
        let (dispatcher, store) = makeDispatcher(state: [
            "todos": .array([.string("a"), .string("b"), .string("c")]),
        ])
        await dispatcher.dispatch(
            ActionBinding(
                action: "removeState",
                params: [
                    "statePath": .value(.string("/todos")),
                    "index": .value(.number(1)),
                ]
            )
        )
        XCTAssertEqual(store.get("/todos"), .array([.string("a"), .string("c")]))
    }

    func testHandlerReceivesResolvedParams() async {
        let received = Box<[String: JSONValue]?>(nil)
        let (dispatcher, _) = makeDispatcher(
            handlers: [
                "save": { params in received.value = params },
            ],
            state: ["name": .string("Ada")]
        )
        await dispatcher.dispatch(
            ActionBinding(
                action: "save",
                params: [
                    "label": .state("/name"),
                    "count": .value(.number(2)),
                ]
            )
        )
        XCTAssertEqual(received.value?["label"], .string("Ada"))
        XCTAssertEqual(received.value?["count"], .number(2))
    }

    func testPreResolvedParamsTakePrecedence() async {
        let received = Box<[String: JSONValue]?>(nil)
        let (dispatcher, store) = makeDispatcher(
            handlers: ["save": { params in received.value = params }],
            state: ["name": .string("Ada")]
        )
        await dispatcher.dispatch(
            ActionBinding(action: "save", params: ["label": .state("/name")]),
            resolvedParams: ["label": .string("Override")]
        )
        XCTAssertEqual(received.value?["label"], .string("Override"))
        XCTAssertEqual(store.get("/name"), .string("Ada"))
    }

    func testSuccessSetAndNavigate() async {
        let navigated = Box<String?>(nil)
        let (dispatcher, store) = makeDispatcher(
            handlers: ["save": { _ in }],
            navigate: { navigated.value = $0 }
        )
        // Deliver inline: the default hops to the main thread, which no run
        // loop pumps while an async test waits.
        dispatcher.deliverToHost = { $0() }

        await dispatcher.dispatch(
            ActionBinding(
                action: "save",
                onSuccess: .actionOnSuccessStep(.set(["/saved": .bool(true)]))
            )
        )
        XCTAssertEqual(store.get("/saved"), .bool(true))

        await dispatcher.dispatch(
            ActionBinding(
                action: "save",
                onSuccess: .actionOnSuccessStep(.navigate("/done"))
            )
        )
        XCTAssertEqual(navigated.value, "/done")
    }

    func testSuccessStepsRunInOrder() async {
        let order = Box<[String]>([])
        let loadingCleared = Box<Bool?>(nil)
        let store = StateStore(["isLoading": .bool(true)])
        let dispatcher = ActionDispatcher(
            store: store,
            handlers: [
                "save": { _ in },
                "check": { _ in
                    loadingCleared.value = store.get("/isLoading") == .bool(false)
                    order.value.append("action:check")
                },
            ],
            navigate: { path in order.value.append("nav:\(path)") }
        )
        dispatcher.deliverToHost = { $0() }

        await dispatcher.dispatch(
            ActionBinding(
                action: "save",
                onSuccess: .array([
                    .set(["/isLoading": .bool(false)]),
                    .action(ActionOnSuccessStepAction(action: "check")),
                    .navigate("/done"),
                ])
            )
        )

        XCTAssertEqual(loadingCleared.value, true, "The set step runs before the next step")
        XCTAssertEqual(store.get("/isLoading"), .bool(false))
        XCTAssertEqual(order.value, ["action:check", "nav:/done"])
    }

    func testChainedStepsStopAtTheChainBudget() async throws {
        let recorder = WarningRecorder()
        let (dispatcher, store) = makeDispatcher(
            handlers: ["save": { _ in }],
            state: ["list": .array([])]
        )
        dispatcher.maxChainSteps = 8

        // A handler list that repeats one push a thousand times would run every
        // copy from a single dispatch without a budget.
        let steps = (0..<1000).map { _ in
            ActionOnSuccessStep.action(
                ActionOnSuccessStepAction(
                    action: "pushState",
                    params: [
                        "statePath": .value(.string("/list")),
                        "value": .value(.string("x")),
                    ]
                )
            )
        }

        await dispatcher.dispatch(
            ActionBinding(action: "save", onSuccess: .array(steps))
        )

        XCTAssertEqual(
            store.get("/list")?.arrayValue?.count,
            8,
            "The list stops at the chain budget"
        )
        XCTAssertEqual(
            recorder.messages.filter { $0.contains("Stopped chained steps") }.count,
            1,
            "Cutting a handler list short warns once"
        )
    }

    func testZeroAndNegativeChainLimitsRunOnlyTheHandler() async throws {
        for limit in [0, -1] {
            let recorder = WarningRecorder()
            let (dispatcher, store) = makeDispatcher(
                handlers: ["save": { _ in }],
                state: ["list": .array([])]
            )
            dispatcher.maxChainSteps = limit

            let steps = (0..<10).map { _ in
                ActionOnSuccessStep.action(
                    ActionOnSuccessStepAction(
                        action: "pushState",
                        params: [
                            "statePath": .value(.string("/list")),
                            "value": .value(.string("x")),
                        ]
                    )
                )
            }

            await dispatcher.dispatch(
                ActionBinding(action: "save", onSuccess: .array(steps))
            )

            XCTAssertEqual(
                store.get("/list")?.arrayValue?.count,
                0,
                "A limit of \(limit) allows no chained step"
            )
            XCTAssertEqual(
                recorder.messages.filter { $0.contains("Stopped chained steps") }.count,
                1,
                "A limit of \(limit) warns once"
            )
        }
    }

    func testChainedErrorStepsStopAtTheChainBudget() async throws {
        struct Failure: LocalizedError {
            var errorDescription: String? { "boom" }
        }

        let recorder = WarningRecorder()
        let (dispatcher, store) = makeDispatcher(
            handlers: ["save": { _ in throw Failure() }],
            state: ["list": .array([])]
        )
        dispatcher.maxChainSteps = 4

        let steps = (0..<100).map { _ in
            ActionOnErrorStep.action(
                ActionOnErrorStepAction(
                    action: "pushState",
                    params: [
                        "statePath": .value(.string("/list")),
                        "value": .value(.string("x")),
                    ]
                )
            )
        }

        await dispatcher.dispatch(
            ActionBinding(action: "save", onError: .array(steps))
        )

        XCTAssertEqual(
            store.get("/list")?.arrayValue?.count,
            4,
            "Error steps share the chain budget"
        )
        XCTAssertEqual(
            recorder.messages.filter { $0.contains("Stopped chained steps") }.count,
            1,
            "Cutting an error list short warns once"
        )
    }

    func testErrorStepsRunInOrder() async {
        struct Failure: LocalizedError {
            var errorDescription: String? { "boom" }
        }

        let order = Box<[String]>([])
        let store = StateStore([:])
        let dispatcher = ActionDispatcher(
            store: store,
            handlers: [
                "save": { _ in throw Failure() },
                "toast": { _ in order.value.append("action:toast") },
            ]
        )

        await dispatcher.dispatch(
            ActionBinding(
                action: "save",
                onError: .array([
                    .set(["/page": .number(1), "/message": .string("$error.message")]),
                    .action(ActionOnErrorStepAction(action: "toast", params: ["message": .value(.string("Failed"))])),
                ])
            )
        )

        XCTAssertEqual(store.get("/page"), .number(1))
        XCTAssertEqual(store.get("/message"), .string("boom"))
        XCTAssertEqual(order.value, ["action:toast"])
    }

    func testThrowingSuccessStepStopsTheSequenceAndRunsOnError() async {
        struct Failure: LocalizedError {
            var errorDescription: String? { "toast failed" }
        }

        let (dispatcher, store) = makeDispatcher(
            handlers: [
                "save": { _ in },
                "toast": { _ in throw Failure() },
            ]
        )

        await dispatcher.dispatch(
            ActionBinding(
                action: "save",
                onSuccess: .array([
                    .set(["/isLoading": .bool(false)]),
                    .action(ActionOnSuccessStepAction(action: "toast")),
                    .set(["/saved": .bool(true)]),
                ]),
                onError: .array([
                    .set(["/error": .string("$error.message")]),
                ])
            )
        )

        XCTAssertEqual(store.get("/isLoading"), .bool(false), "The step before the failure ran")
        XCTAssertNil(store.get("/saved"), "The step after the failure did not run")
        XCTAssertEqual(store.get("/error"), .string("toast failed"), "The failure reaches onError")
    }

    func testChainedSuccessActionResolvesItsParams() async {
        let received = Box<[String: JSONValue]?>(nil)
        let (dispatcher, _) = makeDispatcher(
            handlers: [
                "save": { _ in },
                "toast": { params in received.value = params },
            ],
            state: ["name": .string("Ada")]
        )

        await dispatcher.dispatch(
            ActionBinding(
                action: "save",
                onSuccess: .actionOnSuccessStep(
                    .action(
                        ActionOnSuccessStepAction(
                            action: "toast",
                            params: ["message": .state("/name")]
                        )
                    )
                )
            )
        )

        XCTAssertEqual(received.value?["message"], .string("Ada"))
    }

    func testThrowingErrorStepPropagates() async {
        struct Failure: Error {}

        let store = StateStore([:])
        let context = ActionExecutionContext(
            action: ResolvedAction(
                action: "save",
                onError: .array([
                    .set(["/isLoading": .bool(false)]),
                    .action(ActionOnErrorStepAction(action: "toast")),
                ])
            ),
            handler: { _ in throw Failure() },
            setState: { path, value in store.set(path, value) },
            executeAction: { _ in throw Failure() }
        )

        do {
            try await executeAction(context)
            XCTFail("Expected the error step to propagate")
        } catch {
            XCTAssertEqual(store.get("/isLoading"), .bool(false), "Steps before the failure ran")
        }
    }

    func testExecuteActionRethrowsWithoutAnErrorHandler() async {
        struct Failure: LocalizedError {
            var errorDescription: String? { "unhandled" }
        }

        let context = ActionExecutionContext(
            action: ResolvedAction(action: "save"),
            handler: { _ in throw Failure() },
            setState: { _, _ in }
        )

        do {
            try await executeAction(context)
            XCTFail("Expected the failure to propagate")
        } catch {
            XCTAssertEqual(error.localizedDescription, "unhandled")
        }
    }

    func testDecodesArrayActionCallbacks() async throws {
        let spec = try XCTUnwrap(
            Spec.decodePartial(
                #"{"root":"b","elements":{"b":{"type":"Button","props":{},"on":{"press":{"action":"save","onSuccess":[{"set":{"/isLoading":false}},{"navigate":"/done"}],"onError":[{"set":{"/error":"$error.message"}},{"action":"report","params":{"event":"failed"}}]}}}}}"#
            )
        )
        let element = try XCTUnwrap(spec.elements["b"], "Element with array action callbacks decodes")
        let binding = try XCTUnwrap(element.on?["press"]?.bindings.first)
        XCTAssertEqual(
            binding.onSuccess,
            .array([
                .set(["/isLoading": .bool(false)]),
                .navigate("/done"),
            ])
        )
        XCTAssertEqual(
            binding.onError,
            .array([
                .set(["/error": .string("$error.message")]),
                .action(ActionOnErrorStepAction(action: "report", params: ["event": .value(.string("failed"))])),
            ])
        )

        let encoded = try JSONEncoder().encode(binding)
        XCTAssertEqual(try JSONDecoder().decode(ActionBinding.self, from: encoded), binding)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        XCTAssertNotNil(object["onSuccess"] as? [Any], "The steps stay an array through encoding")
        XCTAssertNotNil(object["onError"] as? [Any], "The steps stay an array through encoding")
    }

    func testDecodesActionCallbacks() async throws {
        let spec = try XCTUnwrap(
            Spec.decodePartial(
                #"{"root":"b","elements":{"b":{"type":"Button","props":{},"on":{"press":{"action":"save","onSuccess":{"action":"track","params":{"event":"saved"}},"onError":{"action":"report"}}}}}}"#
            )
        )
        let element = try XCTUnwrap(spec.elements["b"], "Element with action callbacks decodes")
        let binding = try XCTUnwrap(element.on?["press"]?.bindings.first)
        XCTAssertEqual(
            binding.onSuccess,
            .actionOnSuccessStep(
                .action(ActionOnSuccessStepAction(action: "track", params: ["event": .value(.string("saved"))]))
            )
        )
        XCTAssertEqual(binding.onError, .actionOnErrorStep(.action(ActionOnErrorStepAction(action: "report"))))

        let encoded = try JSONEncoder().encode(binding)
        XCTAssertEqual(try JSONDecoder().decode(ActionBinding.self, from: encoded), binding)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        let onSuccess = try XCTUnwrap(object["onSuccess"] as? [String: Any])
        XCTAssertEqual(onSuccess["action"] as? String, "track")

        let tracked = Box<[String: JSONValue]?>(nil)
        let (dispatcher, _) = makeDispatcher(
            handlers: [
                "save": { _ in },
                "track": { params in tracked.value = params },
            ]
        )
        await dispatcher.dispatch(binding)
        XCTAssertEqual(tracked.value, ["event": .string("saved")])
    }

    func testErrorHandlerWritesMessage() async {
        struct Failure: LocalizedError {
            var errorDescription: String? { "Network down" }
        }

        let (dispatcher, store) = makeDispatcher(
            handlers: ["save": { _ in throw Failure() }]
        )
        await dispatcher.dispatch(
            ActionBinding(
                action: "save",
                onError: .actionOnErrorStep(.set(["/error": .string("$error.message")]))
            )
        )
        XCTAssertEqual(store.get("/error"), .string("Network down"))
    }

    func testUnknownActionWarns() async {
        let recorder = WarningRecorder()
        let (dispatcher, _) = makeDispatcher()
        await dispatcher.dispatch(ActionBinding(action: "doesNotExist"))
        XCTAssertTrue(recorder.messages.contains { $0.contains("Unknown action") })
    }

    func testConfirmCanCancel() async {
        let received = Box<Bool>(false)
        let (dispatcher, _) = makeDispatcher(handlers: ["save": { _ in received.value = true }])
        dispatcher.requestConfirmation = { _ in false }

        await dispatcher.dispatch(
            ActionBinding(
                action: "save",
                confirm: ActionConfirm(title: "Save?", message: "Are you sure?")
            )
        )
        XCTAssertFalse(received.value)
    }

    func testNavigateIsDeliveredToTheHost() async {
        let navigated = Box<[String]>([])
        let (dispatcher, _) = makeDispatcher(
            handlers: ["save": { _ in }],
            navigate: { path in navigated.value.append(path) }
        )
        let deliveries = Box<Int>(0)
        dispatcher.deliverToHost = { work in
            deliveries.value += 1
            work()
        }

        await dispatcher.dispatch(
            ActionBinding(action: "save", onSuccess: .actionOnSuccessStep(.navigate("/done")))
        )

        XCTAssertEqual(deliveries.value, 1, "Navigate goes through host delivery")
        XCTAssertEqual(navigated.value, ["/done"])
    }

    func testRunOnMainThreadRunsInlineOnTheMainThread() {
        // XCTest runs synchronous tests on the main thread; the fast path must
        // not defer the work, so a main-thread host sees navigate immediately.
        XCTAssertTrue(Thread.isMainThread)
        let ran = Box<Bool>(false)
        runOnMainThread { ran.value = true }
        XCTAssertTrue(ran.value)
    }

    func testPushStateExpandsTheIDToken() async throws {
        let (dispatcher, store) = makeDispatcher(state: ["todos": .array([])])

        for _ in 0..<2 {
            await dispatcher.dispatch(
                ActionBinding(
                    action: "pushState",
                    params: [
                        "statePath": .value(.string("/todos")),
                        "value": .value(
                            .object([
                                "id": .string("$id"),
                                "title": .string("Write tests"),
                                "done": .bool(false),
                            ])
                        ),
                    ]
                )
            )
        }

        let todos = try XCTUnwrap(store.get("/todos")?.arrayValue)
        XCTAssertEqual(todos.count, 2)
        let ids = todos.compactMap { $0["id"]?.stringValue }
        XCTAssertEqual(ids.count, 2)
        for id in ids {
            XCTAssertNotEqual(id, "$id")
            XCTAssertNotNil(
                id.range(of: #"^\d+-\d+$"#, options: .regularExpression),
                "Expected a generated id, got \"\(id)\""
            )
        }
        XCTAssertNotEqual(ids[0], ids[1], "Each push gets a new id")
        XCTAssertEqual(todos[0]["title"], .string("Write tests"))
    }

    func testPushStateExpandsTheObjectIDToken() async throws {
        let (dispatcher, store) = makeDispatcher(state: ["todos": .array([])])

        await dispatcher.dispatch(
            ActionBinding(
                action: "pushState",
                params: [
                    "statePath": .value(.string("/todos")),
                    "value": .value(.object(["id": .object(["$id": .bool(true)])])),
                ]
            )
        )

        let todos = try XCTUnwrap(store.get("/todos")?.arrayValue)
        let id = try XCTUnwrap(todos.first?["id"]?.stringValue)
        XCTAssertNotEqual(id, "$id")
        XCTAssertNil(todos.first?["id"]?.objectValue)
    }

    func testOversizedStateWriteIsDropped() async throws {
        let recorder = WarningRecorder()
        let (dispatcher, store) = makeDispatcher(state: ["value": .string("keep")])
        dispatcher.maxStateWriteBytes = 32

        await dispatcher.dispatch(
            ActionBinding(
                action: "setState",
                params: [
                    "statePath": .value(.string("/value")),
                    "value": .value(.string(String(repeating: "x", count: 64))),
                ]
            )
        )

        XCTAssertEqual(store.get("/value"), .string("keep"), "The oversized write is dropped")
        XCTAssertTrue(recorder.messages.contains { $0.contains("state write limit") })
    }

    func testPushStateExpandsTheIDTokenInsideANestedValue() async throws {
        let (dispatcher, store) = makeDispatcher(state: ["todos": .array([])])

        await dispatcher.dispatch(
            ActionBinding(
                action: "pushState",
                params: [
                    "statePath": .value(.string("/todos")),
                    "value": .value(.object(["todo": .object(["id": .string("$id")])])),
                ]
            )
        )

        let todos = try XCTUnwrap(store.get("/todos")?.arrayValue)
        let id = try XCTUnwrap(todos.first?["todo"]?["id"]?.stringValue)
        XCTAssertNotEqual(id, "$id")
    }

    func testDeepStatePathIsDroppedInsteadOfOverflowing() async throws {
        // The path writer recurses once per segment, so a path with thousands
        // of segments would overflow the stack without a limit.
        let recorder = WarningRecorder()
        let (dispatcher, store) = makeDispatcher(state: ["keep": .string("x")])
        let deep = "/" + (0..<5_000).map { "n\($0)" }.joined(separator: "/")

        await dispatcher.dispatch(
            ActionBinding(
                action: "setState",
                params: [
                    "statePath": .value(.string(deep)),
                    "value": .value(.string("x")),
                ]
            )
        )

        XCTAssertEqual(store.snapshot, .object(["keep": .string("x")]))
        XCTAssertTrue(recorder.messages.contains { $0.contains("levels deep") })
    }

    func testOversizedResolvedPushIsRejectedWithoutWalkingItAll() async throws {
        // The spec form of the value is small, but it resolves to thousands of
        // copies of a large array. The check has to stop at its limit instead
        // of measuring every copy.
        let (dispatcher, store) = makeDispatcher(state: [
            "big": .array((0..<50_000).map { .number(Double($0)) }),
        ])
        let raw = JSONValue.array(
            (0..<10_000).map { _ in .object(["$state": .string("/big")]) }
        )

        let start = Date()
        await dispatcher.dispatch(
            ActionBinding(
                action: "pushState",
                params: [
                    "statePath": .value(.string("/list")),
                    "value": .value(raw),
                ]
            )
        )
        let elapsed = Date().timeIntervalSince(start)

        let wrote = store.get("/list") != nil
        XCTAssertFalse(wrote, "The oversized push is dropped")
        XCTAssertLessThan(elapsed, 1, "The check stops at its limit")
    }

    func testConcurrentPushesToTheSameListAreNotLost() async throws {
        // Two watches push to the same list at the same time. Reading the list
        // and writing it back as separate steps lets one push overwrite the
        // other, so each push has to be one step with its read.
        let spec = Spec.decodePartial(
            JSONValue.decode(
                #"""
                {"root":"col","state":{"ta":0,"tb":0,"list":[]},"elements":{
                  "col":{"type":"Column","props":{},"children":["a","b"]},
                  "a":{"type":"Text","props":{},"watch":{"/ta":{"action":"pushState","params":{"statePath":"/list","value":"a"}}}},
                  "b":{"type":"Text","props":{},"watch":{"/tb":{"action":"pushState","params":{"statePath":"/list","value":"b"}}}}
                }}
                """#
            )!
        )
        var registry = Fixtures.recordingRegistry()
        registry.components["Column"] = ComponentDefinition { _ in "Column" }

        var losses = 0
        for _ in 0..<200 {
            let state = StateStore(spec: spec)
            let dispatcher = ActionDispatcher(store: state)
            let tracker = WatchTracker()

            func records() -> [WatchRecord] {
                buildRenderTreeWithWatches(
                    spec: spec,
                    registry: registry,
                    store: state,
                    dispatcher: dispatcher
                ).watches
            }

            tracker.snapshot(records())
            state.set("/ta", .number(1))
            state.set("/tb", .number(1))
            await tracker.process(records(), dispatcher: dispatcher, store: state)

            if state.get("/list")?.arrayValue?.count != 2 {
                losses += 1
            }
        }

        XCTAssertEqual(losses, 0, "Every push reaches the list")
    }

    func testDroppedPushKeepsTheInput() async throws {
        // When the append is dropped, clearing the input would lose what the
        // user typed.
        let recorder = WarningRecorder()
        let (dispatcher, store) = makeDispatcher(state: [
            "draft": .string("unsaved"),
            "list": .array([]),
        ])
        dispatcher.maxStateWriteBytes = 2_000
        store.set(
            "/list",
            .array((0..<3).map { _ in .string(String(repeating: "x", count: 900)) })
        )

        await dispatcher.dispatch(
            ActionBinding(
                action: "pushState",
                params: [
                    "statePath": .value(.string("/list")),
                    "value": .value(.string("new")),
                    "clearStatePath": .value(.string("/draft")),
                ]
            )
        )

        XCTAssertEqual(store.get("/list")?.arrayValue?.count, 3, "The append is dropped")
        XCTAssertEqual(store.get("/draft"), .string("unsaved"), "The input is kept")
        XCTAssertTrue(recorder.messages.contains { $0.contains("state write limits") })
    }

    func testSetStateAppendStaysWithinTheStateWriteLimit() async throws {
        // `setState /list/-` appends, so the list it leaves is what the limit
        // has to cover, not just the value being written.
        let (dispatcher, store) = makeDispatcher(state: ["list": .array([])])
        let chunk = String(repeating: "x", count: 100_000)

        for _ in 0..<60 {
            await dispatcher.dispatch(
                ActionBinding(
                    action: "setState",
                    params: [
                        "statePath": .value(.string("/list/-")),
                        "value": .value(.string(chunk)),
                    ]
                )
            )
        }

        let list = try XCTUnwrap(store.get("/list")?.arrayValue)
        let bytes = measureJSONValue(.array(list), maxDepth: 100)?.bytes ?? .max
        XCTAssertLessThanOrEqual(bytes, 4_000_000, "The list stops growing at the limit")
        XCTAssertLessThan(list.count, 60, "Some appends were dropped")
    }

    func testOnSuccessSetAppendStaysWithinTheStateWriteLimit() async throws {
        // The handler's setState closure takes the same check.
        let (dispatcher, store) = makeDispatcher(handlers: ["noop": { _ in }])
        let chunk = String(repeating: "x", count: 100_000)

        for _ in 0..<60 {
            await dispatcher.dispatch(
                ActionBinding(
                    action: "noop",
                    onSuccess: .actionOnSuccessStep(.set(["/list/-": .string(chunk)]))
                )
            )
        }

        let list = try XCTUnwrap(store.get("/list")?.arrayValue)
        let bytes = measureJSONValue(.array(list), maxDepth: 100)?.bytes ?? .max
        XCTAssertLessThanOrEqual(bytes, 4_000_000)
        XCTAssertLessThan(list.count, 60)
    }

    func testResolveActionInterpolatesConfirmation() {
        let resolved = resolveAction(
            ActionBinding(
                action: "delete",
                params: ["path": .state("/file")],
                confirm: ActionConfirm(title: "Delete ${/file}", message: "Remove ${/file}?")
            ),
            stateModel: .object(["file": .string("notes.txt")])
        )
        XCTAssertEqual(resolved.params["path"], .string("notes.txt"))
        XCTAssertEqual(resolved.confirm?.title, "Delete notes.txt")
        XCTAssertEqual(resolved.confirm?.message, "Remove notes.txt?")
    }

    func testInterpolateStateLeavesAnEmptyReference() {
        let state = JSONValue.object(["file": .string("notes.txt")])

        XCTAssertEqual(interpolateState("${}", stateModel: state), "${}")
        XCTAssertEqual(interpolateState("a ${} b", stateModel: state), "a ${} b")
        XCTAssertEqual(interpolateState("Delete ${/file}?", stateModel: state), "Delete notes.txt?")
    }
}
