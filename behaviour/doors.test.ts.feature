Feature: Explorer doors

  @UC-EXPLORER-12
  Scenario: an agent requests ignored paths
    When an agent requests ignored paths
    Then ignored names appear with a mark

  @UC-EXPLORER-13
  Scenario: an agent requests a path outside the project
    When an agent requests a path outside the project
    Then the tree tool refuses it
