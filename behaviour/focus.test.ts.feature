Feature: Explorer focus

  @UC-EXPLORER-11
  Scenario: I narrow the tree to another part
    When I narrow the tree to another part
    Then the pointed file stays visible
