Feature: Explorer view

  @UC-EXPLORER-9
  Scenario: I reload after opening a folder
    When I reload after opening a folder
    Then the folder opens again

  @UC-EXPLORER-10
  Scenario: I restore a scrolled tree
    When I restore a scrolled tree
    Then the folders load before scrolling
