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
