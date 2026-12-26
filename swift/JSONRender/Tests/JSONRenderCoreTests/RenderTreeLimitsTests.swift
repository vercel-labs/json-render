import XCTest
@testable import JSONRenderCore

final class RenderTreeLimitsTests: XCTestCase {
    /// A spec whose `elements` map is a layered DAG: every element references
    /// the next layer twice, so the full expansion is 2^layers - 1 nodes from a
    /// map of `layers` entries. Forty layers would be over a trillion nodes.
    private func layeredSpec(layers: Int) -> Spec {
        var entries: [String] = []
        for index in 0..<layers {
            let next = index + 1
            let children = next < layers ? "[\"e\(next)\",\"e\(next)\"]" : "[]"
            entries.append("\"e\(index)\":{\"type\":\"Column\",\"props\":{},\"children\":\(children)}")
        }
        let json = "{\"root\":\"e0\",\"elements\":{\(entries.joined(separator: ","))}}"
        return Spec.decodePartial(JSONValue.decode(json)!)
    }

    /// A spec that nests `length` elements in a chain.
    private func chainSpec(length: Int) -> Spec {
        var entries: [String] = []
        for index in 0..<length {
            let children = index + 1 < length ? "[\"e\(index + 1)\"]" : "[]"
            entries.append("\"e\(index)\":{\"type\":\"Column\",\"props\":{},\"children\":\(children)}")
        }
        let json = "{\"root\":\"e0\",\"elements\":{\(entries.joined(separator: ","))}}"
        return Spec.decodePartial(JSONValue.decode(json)!)
    }

    private func nodeCount<Render>(_ element: RenderedElement<Render>) -> Int {
        var count = 1
        for child in element.children {
            count += nodeCount(child)
        }
        for slot in element.slots.values {
            for child in slot {
                count += nodeCount(child)
            }
        }
        return count
    }

    func testLayeredDAGStopsAtTheRenderedNodeLimit() {
        let recorder = WarningRecorder()
        let spec = layeredSpec(layers: 40)

        let start = Date()
        let tree = buildRenderTree(
            spec: spec,
            registry: Fixtures.recordingRegistry(),
            store: StateStore()
        )
        let elapsed = Date().timeIntervalSince(start)

        XCTAssertNil(tree, "A build that reaches a limit renders nothing")
        XCTAssertLessThan(elapsed, 5, "The build stops at the node limit instead of expanding the DAG")
        XCTAssertEqual(
            recorder.messages.filter { $0.contains("rendered node limit") }.count,
            1,
            "The limit is reported once"
        )
    }

    func testChainDeeperThanTheDepthLimitStops() {
        let recorder = WarningRecorder()
        let spec = chainSpec(length: RenderTreeLimits.default.maxDepth + 10)

        let tree = buildRenderTree(
            spec: spec,
            registry: Fixtures.recordingRegistry(),
            store: StateStore()
        )

        XCTAssertNil(tree)
        XCTAssertTrue(recorder.messages.contains { $0.contains("depth limit") })
    }

    func testVisitLimitStopsTheBuild() {
        let recorder = WarningRecorder()
        let spec = Spec.decodePartial(
            JSONValue.decode(
                #"{"root":"r","elements":{"r":{"type":"Column","props":{},"children":["missing-a","missing-b","missing-c"]}}}"#
            )!
        )

        let tree = buildRenderTree(
            spec: spec,
            registry: Fixtures.recordingRegistry(),
            store: StateStore(),
            limits: RenderTreeLimits(maxDepth: 10, maxRenderedNodes: 10, maxWork: 2)
        )

        XCTAssertNil(tree)
        XCTAssertTrue(recorder.messages.contains { $0.contains("element visit limit") })
    }

    func testDepthLimitCountsTheRootAsOneLevel() {
        let rootOnly = Spec.decodePartial(
            JSONValue.decode(#"{"root":"r","elements":{"r":{"type":"Column","props":{}}}}"#)!
        )
        let withChild = Spec.decodePartial(
            JSONValue.decode(
                #"{"root":"r","elements":{"r":{"type":"Column","props":{},"children":["c"]},"c":{"type":"Text","props":{}}}}"#
            )!
        )
        let limits = RenderTreeLimits(maxDepth: 1, maxRenderedNodes: 10, maxWork: 10)
        let registry = Fixtures.recordingRegistry()

        XCTAssertNotNil(
            buildRenderTree(spec: rootOnly, registry: registry, store: StateStore(), limits: limits)
        )
        XCTAssertNil(
            buildRenderTree(spec: withChild, registry: registry, store: StateStore(), limits: limits)
        )
    }

    func testSpecWithinTheLimitsRendersCompletely() throws {
        let spec = layeredSpec(layers: 5)

        let tree = try XCTUnwrap(
            buildRenderTree(
                spec: spec,
                registry: Fixtures.recordingRegistry(),
                store: StateStore(),
                limits: RenderTreeLimits(maxDepth: 10, maxRenderedNodes: 31, maxWork: 100)
            )
        )

        XCTAssertEqual(nodeCount(tree), 31)
    }

    /// A repeat container whose per-item filter expands `template` for each
    /// row. Without a shared budget every row resolves the whole template.
    private func filterTemplateSpec(
        rows: Int,
        template: String,
        condition: JSONValue
    ) -> Spec {
        let source = String(repeating: "x", count: 512)
        return Spec.decodePartial(
            JSONValue.object([
                "root": .string("list"),
                "state": .object([
                    "source": .string(source),
                    "rows": .array((0..<rows).map { index in
                        .object([
                            "id": .number(Double(index)),
                            "label": .string("row\(index)"),
                            "status": .string("todo"),
                        ])
                    }),
                ]),
                "elements": .object([
                    "list": .object([
                        "type": .string("Column"),
                        "props": .object([:]),
                        "repeat": .object(["statePath": .string("/rows")]),
                        "visible": condition,
                        "children": .array([.string("row")]),
                    ]),
                    "row": .object([
                        "type": .string("Text"),
                        "props": .object([
                            "text": .object(["$template": .string(template)]),
                        ]),
                    ]),
                ]),
            ])
        )
    }

    func testPerItemFilterTemplatesDrawFromTheBuildBudget() {
        let recorder = WarningRecorder()
        let spec = filterTemplateSpec(
            rows: 40,
            template: "row",
            condition: .object([
                "$value": .object(["$template": .string("${label}${/source}")]),
                "eq": .string("never"),
            ])
        )

        let tree = buildRenderTree(
            spec: spec,
            registry: Fixtures.recordingRegistry(),
            store: StateStore(spec: spec),
            limits: RenderTreeLimits(maxResolvedPropBytes: 8_000)
        )

        XCTAssertNil(tree, "The build stops when filter expansions spend the shared budget")
        XCTAssertTrue(
            recorder.messages.contains { $0.contains("resolved prop size limit") },
            "Stopping at the condition budget warns"
        )
    }

    func testEqualityOperandTemplatesDrawFromTheBuildBudget() {
        let recorder = WarningRecorder()
        let spec = filterTemplateSpec(
            rows: 40,
            template: "row",
            condition: .object([
                "$item": .string("status"),
                "eq": .object(["$template": .string("${/source}${/source}")]),
            ])
        )

        let tree = buildRenderTree(
            spec: spec,
            registry: Fixtures.recordingRegistry(),
            store: StateStore(spec: spec),
            limits: RenderTreeLimits(maxResolvedPropBytes: 8_000)
        )

        XCTAssertNil(tree, "Comparison operand expansions share the build budget")
        XCTAssertTrue(
            recorder.messages.contains { $0.contains("resolved prop size limit") },
            "Stopping at the operand budget warns"
        )
    }

    func testConditionTemplatesInPropsDrawFromTheBuildBudget() {
        let recorder = WarningRecorder()
        let condition: [String: JSONValue] = [
            "$value": .object(["$template": .string("${label}${/source}")]),
            "eq": .string("never"),
        ]
        var spec = filterTemplateSpec(
            rows: 40,
            template: "row",
            condition: .object(["$item": .string("status"), "eq": .string("todo")])
        )
        // Put the expanding condition inside a `$cond` prop so prop
        // resolution evaluates it per row.
        spec.elements["row"]?.props = [
            "text": .object([
                "$cond": .object(condition),
                "$then": .string("yes"),
                "$else": .string("no"),
            ]),
        ]

        let tree = buildRenderTree(
            spec: spec,
            registry: Fixtures.recordingRegistry(),
            store: StateStore(spec: spec),
            limits: RenderTreeLimits(maxResolvedPropBytes: 8_000)
        )

        XCTAssertNil(tree, "$cond conditions share the build budget")
        XCTAssertTrue(
            recorder.messages.contains { $0.contains("resolved prop size limit") },
            "Stopping at the $cond budget warns"
        )
    }

    func testConditionArrayTemplatesShareOneBudget() {
        let recorder = WarningRecorder()
        // Twelve rows, each expanding one 512-byte template per condition.
        // One condition per row fits the 8,000-byte budget; both conditions
        // together do not, so the test only passes when the first condition
        // evaluates true and the second one runs from the same budget.
        let spec = filterTemplateSpec(
            rows: 12,
            template: "row",
            condition: .array([
                .object([
                    "$value": .object(["$template": .string("${label}${/source}")]),
                    "neq": .string(""),
                ]),
                .object([
                    "$value": .object(["$template": .string("${/source}${label}")]),
                    "eq": .string("never"),
                ]),
            ])
        )

        let tree = buildRenderTree(
            spec: spec,
            registry: Fixtures.recordingRegistry(),
            store: StateStore(spec: spec),
            limits: RenderTreeLimits(maxResolvedPropBytes: 8_000)
        )

        XCTAssertNil(tree, "Each condition in an array draws from the same budget")
        XCTAssertTrue(
            recorder.messages.contains { $0.contains("resolved prop size limit") },
            "Stopping at the array budget warns"
        )
    }

    func testConditionValueArrayAllocationDrawsFromTheBuildBudget() {
        // A `$value` that resolves an array allocates one slot per member on
        // every evaluation, so the allocation draws from the build budget
        // instead of repeating for free in each row.
        let recorder = WarningRecorder()
        let numbers = (0..<200).map { JSONValue.number(Double($0)) }
        let spec = filterTemplateSpec(
            rows: 40,
            template: "row",
            condition: .object([
                "$value": .array([.object(["$item": .string("id")])] + numbers),
                "eq": .number(-1),
            ])
        )

        let tree = buildRenderTree(
            spec: spec,
            registry: Fixtures.recordingRegistry(),
            store: StateStore(spec: spec),
            limits: RenderTreeLimits(maxResolvedPropBytes: 8_000)
        )

        XCTAssertNil(tree, "Array allocation inside $value shares the build budget")
        XCTAssertTrue(
            recorder.messages.contains { $0.contains("resolved prop size limit") },
            "Stopping at the array allocation warns"
        )
    }

    func testCustomLimitsAllowADeeperSpec() throws {
        let spec = chainSpec(length: RenderTreeLimits.default.maxDepth + 10)

        let tree = try XCTUnwrap(
            buildRenderTree(
                spec: spec,
                registry: Fixtures.recordingRegistry(),
                store: StateStore(),
                limits: RenderTreeLimits(maxDepth: 500, maxRenderedNodes: 10_000, maxWork: 10_000)
            )
        )

        XCTAssertEqual(nodeCount(tree), RenderTreeLimits.default.maxDepth + 10)
    }
}
