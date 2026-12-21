Feature: Explorer render

  @UC-EXPLORER-1
  Scenario: I press files and directories
    When I press files and directories
    Then files point and directories toggle

  @UC-EXPLORER-2
  Scenario: I open a project
    When I open a project
    Then its root listing appears

  @UC-EXPLORER-3
  Scenario: I retry after a server outage
    When I retry after a server outage
    Then Explorer reads the tree again

  @UC-EXPLORER-4
  Scenario: I press Refresh
    When I press Refresh
    Then the root is read again
