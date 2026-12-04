`timescale 1ns / 1ps

module hec(
    input         clk,
    input         rst,
    input  [26:0] hdr,
    output        busy,
    output [12:0] hec
    );

    logic [11:0] bch;
    logic        dat_par;
    logic        hdr_par;

    bch BCH(
        .clk(clk),
        .rst(rst),
        .dat(hdr),
        .busy(busy),
        .bch(bch)
    );

    always_ff @(posedge clk) begin
        if (rst)
            dat_par <= ^hdr;
    end

    assign hdr_par = dat_par ^ (^bch);
    assign hec = {bch, hdr_par};

endmodule