import XCTest
@testable import JSONRenderCore

final class VisibilityTests: XCTestCase {
    private func condition(_ json: String) -> VisibilityCondition? {
        guard let value = JSONValue.decode(json) else {
            XCTFail("Test JSON is invalid")
            return nil
        }
        guard let condition = value.decoded(as: VisibilityCondition.self) else {
            XCTFail("Condition did not decode")
            return nil
        }
        return condition
    }

    private func stateModel(_ json: String) -> JSONValue {
        guard let value = JSONValue.decode(json) else {
            XCTFail("Test state is invalid")
            return .object([:])
        }
        return value
    }

    func testValueConditionWithLiteral() {
        guard let condition = condition(#"{"$value": 5, "gte": 5}"#) else { return }
        XCTAssertTrue(evaluateVisibility(condition, VisibilityContext(stateModel: [:])))
    }

    func testValueConditionWithStateReference() {
        guard let condition = condition(#"{"$value": {"$state": "/count"}, "lt": 3}"#) else { return }
        let context = VisibilityContext(stateModel: stateModel(#"{"count": 2}"#))
        XCTAssertTrue(evaluateVisibility(condition, context))
    }

    func testValueConditionWithItemPath() {
        guard let condition = condition(#"{"$value": {"$item": "qty"}, "gte": 2}"#) else { return }
        let context = VisibilityContext(
            stateModel: [:],
            repeatItem: stateModel(#"{"qty": 3}"#)
        )
        XCTAssertTrue(evaluateVisibility(condition, context))
    }

    func testValueConditionWithItemTemplate() {
        guard let condition = condition(#"{"$value": {"$template": "${qty}"}, "eq": "2"}"#) else { return }
        let context = VisibilityContext(
            stateModel: [:],
            repeatItem: stateModel(#"{"qty": 2}"#)
        )
        XCTAssertTrue(evaluateVisibility(condition, context))
    }

    func testValueConditionTruthinessAndNot() {
        guard let truthy = condition(#"{"$value": {"$state": "/n"}}"#) else { return }
        guard let inverted = condition(#"{"$value": {"$state": "/n"}, "gt": 0, "not": true}"#) else {
            return
        }
        let context = VisibilityContext(stateModel: stateModel(#"{"n": 0}"#))
        XCTAssertFalse(evaluateVisibility(truthy, context))
        XCTAssertTrue(evaluateVisibility(inverted, context))
    }

    func testRecordOperandResolvesItemPath() {
        guard let condition = condition(#"{"$state": "/n", "gt": {"$item": "qty"}}"#) else { return }
        let context = VisibilityContext(
            stateModel: stateModel(#"{"n": 3}"#),
            repeatItem: stateModel(#"{"qty": 2}"#)
        )
        XCTAssertTrue(evaluateVisibility(condition, context))
    }

    func testDynamicValueFallsBackWhenStateIsNotAString() {
        guard let value = JSONValue.decode(#"{"$state": false, "$item": "qty"}"#),
              let dynamic = value.decoded(as: DynamicValue.self) else {
            XCTFail("DynamicValue did not decode")
            return
        }
        XCTAssertEqual(
            dynamic,
            .value(.object(["$state": .bool(false), "$item": .string("qty")])),
            "A non-string $state falls back to the JSON value instead of throwing"
        )
    }

    func testComparisonValueFallsBackToRecordWhenStateIsNotAString() {
        guard let value = JSONValue.decode(#"{"$state": false, "$item": "qty"}"#),
              let comparison = value.decoded(as: ComparisonValue.self) else {
            XCTFail("ComparisonValue did not decode")
            return
        }
        XCTAssertEqual(
            comparison,
            .record(["$state": .bool(false), "$item": .string("qty")])
        )
    }

    func testConditionWithNonStringStateDecodesAsItemCondition() {
        guard let value = JSONValue.decode(#"{"$state": false, "$item": "qty"}"#),
              let condition = value.decoded(as: VisibilityCondition.self) else {
            XCTFail("Condition did not decode")
            return
        }
        guard case .singleCondition(.itemCondition(let item)) = condition else {
            XCTFail("Expected an item condition")
            return
        }
        XCTAssertEqual(item.item, "qty")
    }

    func testEqualityResolvesItemOperand() {
        guard let condition = condition(#"{"$state": "/n", "eq": {"$item": "qty"}}"#) else { return }
        let context = VisibilityContext(
            stateModel: stateModel(#"{"n": 3}"#),
            repeatItem: stateModel(#"{"qty": 3}"#)
        )
        XCTAssertTrue(evaluateVisibility(condition, context))
    }

    func testInequalityResolvesItemTemplateOperand() {
        guard let condition = condition(
            #"{"$state": "/n", "neq": {"$template": "${qty}"}}"#
        ) else { return }
        let context = VisibilityContext(
            stateModel: stateModel(#"{"n": "3"}"#),
            repeatItem: stateModel(#"{"qty": 3}"#)
        )
        XCTAssertFalse(evaluateVisibility(condition, context))
    }

    func testEqualityComparesLiteralOperandByValue() {
        guard let condition = condition(#"{"$value": 2, "eq": 2}"#) else { return }
        XCTAssertTrue(evaluateVisibility(condition, VisibilityContext(stateModel: [:])))
    }

    func testValueConditionResolvesRegisteredFunction() {
        guard let condition = condition(
            #"{"$value": {"$computed": "double", "args": {"n": {"$state": "/n"}}}, "eq": 4}"#
        ) else { return }
        let context = VisibilityContext(
            stateModel: stateModel(#"{"n": 2}"#),
            functions: ["double": { arguments in
                .number((arguments["n"]?.doubleValue ?? 0) * 2)
            }]
        )
        XCTAssertTrue(evaluateVisibility(condition, context))
    }

    func testValueConditionResolvesRegisteredDirective() {
        guard let condition = condition(
            #"{"$value": {"$double": 2}, "eq": 4}"#
        ) else { return }
        let double = Directive(name: "$double") { value, _ in
            guard case .object(let object) = value else { return nil }
            return .number((object["$double"]?.doubleValue ?? 0) * 2)
        }
        let context = VisibilityContext(
            stateModel: [:],
            directives: ["$double": double]
        )
        XCTAssertTrue(evaluateVisibility(condition, context))
    }

    func testComparisonOperandResolvesRegisteredDirective() {
        guard let condition = condition(
            #"{"$state": "/n", "eq": {"$double": {"$state": "/half"}}}"#
        ) else { return }
        let double = Directive(name: "$double") { value, context in
            guard case .object(let object) = value else { return nil }
            let inner = resolvePropValue(object["$double"] ?? .null, context)
            return .number((inner?.doubleValue ?? 0) * 2)
        }
        let context = VisibilityContext(
            stateModel: stateModel(#"{"n": 4, "half": 2}"#),
            directives: ["$double": double]
        )
        XCTAssertTrue(evaluateVisibility(condition, context))
    }

    func testBindItemOperandUsesRepeatBasePath() {
        guard let condition = condition(
            #"{"$value": {"$bindItem": "qty"}, "gte": 2}"#
        ) else { return }
        let context = VisibilityContext(
            stateModel: stateModel(#"{"items": [{"qty": 3}]}"#),
            repeatItem: stateModel(#"{"qty": 3}"#),
            repeatIndex: 0,
            repeatBasePath: "/items/0"
        )
        XCTAssertTrue(evaluateVisibility(condition, context))
    }

    func testConditionUsesItemScopeIgnoresLiteralOperand() {
        XCTAssertFalse(
            conditionUsesItemScope(
                condition(#"{"$state": "/n", "eq": {"note": {"$item": "qty"}}}"#)
            )
        )
        XCTAssertTrue(
            conditionUsesItemScope(
                condition(
                    #"{"$state": "/n", "eq": {"$computed": "pick", "args": {"v": {"$item": "qty"}}}}"#
                )
            )
        )
    }

    func testConditionUsesItemScopeFollowsResolutionPrecedence() {
        // `$cond` resolves before `$template`, so the branch that reads
        // `$item` is the one evaluation reaches, and the unused template is
        // ignored.
        XCTAssertTrue(
            conditionUsesItemScope(
                condition(
                    #"{"$value": {"$cond": true, "$then": {"$item": "qty"}, "$else": 0, "$template": "unused"}, "gt": 0}"#
                )
            )
        )
        XCTAssertTrue(
            conditionUsesItemScope(
                condition(
                    #"{"$value": {"$template": "unused", "$cond": true, "$then": {"$item": "qty"}, "$else": 0}, "gt": 0}"#
                )
            )
        )

        // The reverse: `$state` and `$computed` resolve before `$template`,
        // so an item-reading template resolution never interpolates does not
        // count.
        XCTAssertFalse(
            conditionUsesItemScope(
                condition(#"{"$value": {"$template": "${qty}", "$state": "/qty"}, "gt": 0}"#)
            )
        )
        XCTAssertFalse(
            conditionUsesItemScope(
                condition(
                    #"{"$value": {"$computed": "pick", "args": {"value": {"$state": "/n"}}, "$template": "${qty}"}, "gt": 0}"#
                )
            )
        )
        XCTAssertTrue(
            conditionUsesItemScope(
                condition(
                    #"{"$value": {"$computed": "pick", "args": {"value": {"$item": "qty"}}, "$template": "${/n}"}, "gt": 0}"#
                )
            )
        )
    }

    func testConditionUsesItemScopeWalksRawCondCondition() {
        // A `$cond` inside `$value` is classified from its raw JSON, so an
        // item reference in the condition or in a nested group counts.
        XCTAssertTrue(
            conditionUsesItemScope(
                condition(
                    #"{"$value": {"$cond": {"$item": "qty", "gt": 0}, "$then": 1, "$else": 0}, "gt": 0}"#
                )
            )
        )
        XCTAssertTrue(
            conditionUsesItemScope(
                condition(
                    #"{"$value": {"$cond": {"$and": [{"$state": "/on"}, {"$item": "qty", "gt": 0}]}, "$then": 1, "$else": 0}, "gt": 0}"#
                )
            )
        )
        XCTAssertFalse(
            conditionUsesItemScope(
                condition(
                    #"{"$value": {"$cond": {"$state": "/qty", "gt": 0}, "$then": {"$state": "/a"}, "$else": {"$state": "/b"}}, "gt": 0}"#
                )
            )
        )
    }

    func testConditionUsesItemScope() {
        XCTAssertTrue(
            conditionUsesItemScope(condition(#"{"$state": "/n", "gt": {"$item": "qty"}}"#))
        )
        XCTAssertTrue(
            conditionUsesItemScope(
                condition(#"{"$value": {"$template": "${qty}"}, "eq": "2"}"#)
            )
        )
        XCTAssertFalse(
            conditionUsesItemScope(
                condition(#"{"$value": {"$template": "${/n}"}, "eq": "2"}"#)
            )
        )
        XCTAssertFalse(
            conditionUsesItemScope(condition(#"{"$state": "/n", "gt": {"$state": "/limit"}}"#))
        )
    }

    func testSplitRepeatVisibilityPartitionsMixedConditions() {
        guard let condition = condition(
            #"{"$and": [{"$state": "/show", "eq": true}, {"$item": "status", "eq": "todo"}]}"#
        ) else { return }
        let split = splitRepeatVisibility(condition)
        XCTAssertNotNil(split.container)
        XCTAssertNotNil(split.itemFilter)
    }
}
