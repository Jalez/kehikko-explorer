Feature: Explorer menu

  @UC-EXPLORER-5
  Scenario: I choose Copy Path
    When I choose Copy Path
    Then the clipboard receives the absolute path

  @UC-EXPLORER-6
  Scenario: I choose Copy Relative Path
    When I choose Copy Relative Path
    Then the clipboard receives a project-relative path

  @UC-EXPLORER-7
  Scenario: I press Shift+F10
    When I press Shift+F10
    Then the context menu opens

  @UC-EXPLORER-8
  Scenario: I drag a file
    When I drag a file
    Then the payload identifies the project and file
